import type {
  ExpressionPreviewResult,
  ExpressionValidationError,
  ExpressionValidationResult,
  ExpressionValueType,
  ProfileComputationMode
} from '@wondertech/shared';
import { escapeSqlLiteral, quoteIdent, runRawSql } from './duckdb.js';

// ============================================================================
// WonderTech BI — Phase 3A: Safe AST Expression Engine
// ============================================================================
// Architecture Decision:
//   Implemented as a dedicated zero-dependency recursive-descent lexer, parser,
//   static type checker, dependency graph analyzer, and DuckDB SQL compiler.
//   Never uses eval(), Function(), or raw user SQL interpolation.
// ============================================================================

const MAX_EXPRESSION_LENGTH = 4000;
const MAX_AST_DEPTH = 32;
const MAX_AST_NODES = 250;

// ----------------------------------------------------------------------------
// 1. Lexer (Tokenization)
// ----------------------------------------------------------------------------

type TokenKind =
  | 'NUMBER'
  | 'STRING'
  | 'IDENT'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'EOF';

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
  quoted?: boolean;
}

class ExprSyntaxError extends Error {
  code: string;
  position: number;
  token?: string;
  constructor(code: string, message: string, position: number, token?: string) {
    super(message);
    this.code = code;
    this.position = position;
    this.token = token;
  }
}

export function tokenizeExpression(input: string): Token[] {
  if (typeof input !== 'string') {
    throw new ExprSyntaxError('EMPTY_EXPRESSION', 'Expression must be a string.', 0);
  }
  if (input.length > MAX_EXPRESSION_LENGTH) {
    throw new ExprSyntaxError(
      'EXPRESSION_TOO_LONG',
      `Expression exceeds maximum length of ${MAX_EXPRESSION_LENGTH} characters.`,
      MAX_EXPRESSION_LENGTH
    );
  }

  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Block SQL comments & statement terminators explicitly
    if (ch === ';') {
      throw new ExprSyntaxError('FORBIDDEN_SYNTAX', 'Semicolons and multi-statement expressions are not allowed.', i, ';');
    }
    if ((ch === '-' && input[i + 1] === '-') || (ch === '/' && input[i + 1] === '*')) {
      throw new ExprSyntaxError('FORBIDDEN_SYNTAX', 'SQL comments are not allowed inside expressions.', i, input.slice(i, i + 2));
    }

    // Single-quoted string literal
    if (ch === "'") {
      const start = i;
      i++;
      let val = '';
      let closed = false;
      while (i < n) {
        if (input[i] === "'" && input[i + 1] === "'") {
          val += "'";
          i += 2;
          continue;
        }
        if (input[i] === "'") {
          i++;
          closed = true;
          break;
        }
        val += input[i++];
      }
      if (!closed) {
        throw new ExprSyntaxError('UNTERMINATED_STRING', 'Unterminated string literal.', start, "'");
      }
      tokens.push({ kind: 'STRING', value: val, pos: start });
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      const start = i;
      i++;
      let val = '';
      let closed = false;
      while (i < n) {
        if (input[i] === '"' && input[i + 1] === '"') {
          val += '"';
          i += 2;
          continue;
        }
        if (input[i] === '"') {
          i++;
          closed = true;
          break;
        }
        val += input[i++];
      }
      if (!closed || !val) {
        throw new ExprSyntaxError('UNTERMINATED_IDENT', 'Unterminated or empty quoted column identifier.', start, '"');
      }
      tokens.push({ kind: 'IDENT', value: val, pos: start, quoted: true });
      continue;
    }

    // Bracketed identifier [column name]
    if (ch === '[') {
      const start = i;
      i++;
      let val = '';
      let closed = false;
      while (i < n) {
        if (input[i] === ']') {
          i++;
          closed = true;
          break;
        }
        val += input[i++];
      }
      if (!closed || !val.trim()) {
        throw new ExprSyntaxError('UNTERMINATED_IDENT', 'Unterminated or empty bracketed column identifier.', start, '[');
      }
      tokens.push({ kind: 'IDENT', value: val.trim(), pos: start, quoted: true });
      continue;
    }

    // Numbers (integers & decimals)
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(input[i + 1]))) {
      const start = i;
      let raw = '';
      let dots = 0;
      while (i < n && /[0-9.]/.test(input[i])) {
        if (input[i] === '.') dots++;
        if (dots > 1) {
          throw new ExprSyntaxError('INVALID_NUMBER', `Malformed numeric literal near "${raw}."`, start, raw);
        }
        raw += input[i++];
      }
      tokens.push({ kind: 'NUMBER', value: raw, pos: start });
      continue;
    }

    // Two-char comparison operators
    const two = input.slice(i, i + 2);
    if (two === '!=' || two === '<>' || two === '>=' || two === '<=') {
      tokens.push({ kind: 'OP', value: two === '<>' ? '!=' : two, pos: i });
      i += 2;
      continue;
    }

    // Single-char operators & punctuation
    if ('+-*/%=><'.includes(ch)) {
      tokens.push({ kind: 'OP', value: ch, pos: i });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'LPAREN', value: '(', pos: i });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'RPAREN', value: ')', pos: i });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'COMMA', value: ',', pos: i });
      i++;
      continue;
    }

    // Bare identifier or keyword
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      let raw = '';
      while (i < n && /[A-Za-z0-9_]/.test(input[i])) {
        raw += input[i++];
      }
      tokens.push({ kind: 'IDENT', value: raw, pos: start, quoted: false });
      continue;
    }

    throw new ExprSyntaxError('UNEXPECTED_CHAR', `Unexpected character "${ch}" at position ${i}.`, i, ch);
  }

  tokens.push({ kind: 'EOF', value: '', pos: n });
  return tokens;
}

// ----------------------------------------------------------------------------
// 2. AST Node Definitions & Recursive-Descent Parser
// ----------------------------------------------------------------------------

export type ExprNode =
  | { kind: 'literal'; valueType: 'integer' | 'decimal' | 'string' | 'boolean' | 'null'; value: string | number | boolean | null; pos: number }
  | { kind: 'column'; name: string; pos: number }
  | { kind: 'unary'; op: '-' | '+' | 'NOT'; arg: ExprNode; pos: number }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '%' | '=' | '!=' | '>' | '<' | '>=' | '<=' | 'AND' | 'OR'; left: ExprNode; right: ExprNode; pos: number }
  | { kind: 'is_null'; arg: ExprNode; negated: boolean; pos: number }
  | { kind: 'call'; fn: string; args: ExprNode[]; pos: number }
  | { kind: 'case'; branches: { when: ExprNode; then: ExprNode }[]; elseBranch?: ExprNode; pos: number }
  | { kind: 'cast'; arg: ExprNode; targetType: ExpressionValueType; pos: number };

const FORBIDDEN_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER',
  'CREATE', 'ATTACH', 'DETACH', 'COPY', 'EXPORT', 'IMPORT', 'PRAGMA', 'CALL',
  'INSTALL', 'LOAD', 'SET', 'RESET', 'EXEC', 'EXECUTE', 'UNION', 'JOIN',
  'WITH', 'INTO', 'TABLE', 'VIEW', 'SECRET'
]);

const CAST_TYPE_MAP: Record<string, ExpressionValueType> = {
  STRING: 'string',
  VARCHAR: 'string',
  TEXT: 'string',
  INT: 'integer',
  INTEGER: 'integer',
  BIGINT: 'integer',
  DECIMAL: 'decimal',
  NUMERIC: 'decimal',
  FLOAT: 'float',
  DOUBLE: 'float',
  BOOL: 'boolean',
  BOOLEAN: 'boolean',
  DATE: 'date',
  TIMESTAMP: 'timestamp'
};

class Parser {
  private tokens: Token[];
  private idx = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.idx];
  }

  private consume(): Token {
    return this.tokens[this.idx++];
  }

  private isKeyword(kw: string): boolean {
    const t = this.peek();
    return t.kind === 'IDENT' && !t.quoted && t.value.toUpperCase() === kw;
  }

  private expect(kind: TokenKind, msg: string): Token {
    const t = this.peek();
    if (t.kind !== kind) {
      throw new ExprSyntaxError('SYNTAX_ERROR', `${msg} (found "${t.value || 'end of expression'}").`, t.pos, t.value);
    }
    return this.consume();
  }

  private expectKeyword(kw: string): Token {
    if (!this.isKeyword(kw)) {
      const t = this.peek();
      throw new ExprSyntaxError('SYNTAX_ERROR', `Expected keyword "${kw}" (found "${t.value || 'end of expression'}").`, t.pos, t.value);
    }
    return this.consume();
  }

  parse(): ExprNode {
    if (this.peek().kind === 'EOF') {
      throw new ExprSyntaxError('EMPTY_EXPRESSION', 'Expression cannot be empty.', 0);
    }
    const node = this.parseOr();
    if (this.peek().kind !== 'EOF') {
      const t = this.peek();
      throw new ExprSyntaxError('TRAILING_TOKEN', `Unexpected token "${t.value}" at position ${t.pos}.`, t.pos, t.value);
    }
    return node;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.isKeyword('OR')) {
      const opTok = this.consume();
      const right = this.parseAnd();
      left = { kind: 'binary', op: 'OR', left, right, pos: opTok.pos };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseNot();
    while (this.isKeyword('AND')) {
      const opTok = this.consume();
      const right = this.parseNot();
      left = { kind: 'binary', op: 'AND', left, right, pos: opTok.pos };
    }
    return left;
  }

  private parseNot(): ExprNode {
    if (this.isKeyword('NOT')) {
      const tok = this.consume();
      const arg = this.parseNot();
      return { kind: 'unary', op: 'NOT', arg, pos: tok.pos };
    }
    return this.parseComparison();
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive();

    // IS [NOT] NULL
    if (this.isKeyword('IS')) {
      const isTok = this.consume();
      let negated = false;
      if (this.isKeyword('NOT')) {
        this.consume();
        negated = true;
      }
      this.expectKeyword('NULL');
      return { kind: 'is_null', arg: left, negated, pos: isTok.pos };
    }

    const t = this.peek();
    if (t.kind === 'OP' && (t.value === '=' || t.value === '!=' || t.value === '>' || t.value === '<' || t.value === '>=' || t.value === '<=')) {
      this.consume();
      const right = this.parseAdditive();
      left = { kind: 'binary', op: t.value, left, right, pos: t.pos };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().kind === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const opTok = this.consume();
      const right = this.parseMultiplicative();
      left = { kind: 'binary', op: opTok.value as '+' | '-', left, right, pos: opTok.pos };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (this.peek().kind === 'OP' && (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')) {
      const opTok = this.consume();
      const right = this.parseUnary();
      left = { kind: 'binary', op: opTok.value as '*' | '/' | '%', left, right, pos: opTok.pos };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'OP' && (t.value === '-' || t.value === '+')) {
      this.consume();
      const arg = this.parseUnary();
      return { kind: 'unary', op: t.value, arg, pos: t.pos };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();

    if (t.kind === 'LPAREN') {
      this.consume();
      const expr = this.parseOr();
      this.expect('RPAREN', 'Expected closing parenthesis ")"');
      return expr;
    }

    if (t.kind === 'NUMBER') {
      this.consume();
      const num = Number(t.value);
      if (!Number.isFinite(num)) {
        throw new ExprSyntaxError('INVALID_NUMBER', `Numeric literal "${t.value}" is not finite.`, t.pos, t.value);
      }
      return {
        kind: 'literal',
        valueType: t.value.includes('.') ? 'decimal' : 'integer',
        value: num,
        pos: t.pos
      };
    }

    if (t.kind === 'STRING') {
      this.consume();
      return { kind: 'literal', valueType: 'string', value: t.value, pos: t.pos };
    }

    if (t.kind === 'IDENT') {
      const upper = t.value.toUpperCase();
      if (!t.quoted) {
        if (FORBIDDEN_KEYWORDS.has(upper)) {
          throw new ExprSyntaxError(
            'FORBIDDEN_KEYWORD',
            `SQL keyword "${upper}" is not permitted in row-level expressions.`,
            t.pos,
            t.value
          );
        }
        if (upper === 'TRUE' || upper === 'FALSE') {
          this.consume();
          return { kind: 'literal', valueType: 'boolean', value: upper === 'TRUE', pos: t.pos };
        }
        if (upper === 'NULL') {
          this.consume();
          return { kind: 'literal', valueType: 'null', value: null, pos: t.pos };
        }
        if (upper === 'CASE') {
          return this.parseCase();
        }
        if (upper === 'CAST') {
          return this.parseCast();
        }
        if (upper === 'EXTRACT') {
          return this.parseExtract();
        }
      }

      // Function call: unquoted IDENT followed by '('
      if (!t.quoted && this.tokens[this.idx + 1]?.kind === 'LPAREN') {
        const fnTok = this.consume();
        this.consume(); // '('
        const args: ExprNode[] = [];
        if (this.peek().kind !== 'RPAREN') {
          args.push(this.parseOr());
          while (this.peek().kind === 'COMMA') {
            this.consume();
            args.push(this.parseOr());
          }
        }
        this.expect('RPAREN', `Expected ")" to close function call ${fnTok.value}(...)`);
        return { kind: 'call', fn: fnTok.value.toUpperCase(), args, pos: fnTok.pos };
      }

      // Column reference
      this.consume();
      return { kind: 'column', name: t.value, pos: t.pos };
    }

    throw new ExprSyntaxError(
      'SYNTAX_ERROR',
      `Unexpected token "${t.value || 'end of expression'}" at position ${t.pos}.`,
      t.pos,
      t.value
    );
  }

  private parseCase(): ExprNode {
    const start = this.expectKeyword('CASE');
    const branches: { when: ExprNode; then: ExprNode }[] = [];
    while (this.isKeyword('WHEN')) {
      this.consume();
      const when = this.parseOr();
      this.expectKeyword('THEN');
      const then = this.parseOr();
      branches.push({ when, then });
    }
    if (branches.length === 0) {
      throw new ExprSyntaxError('SYNTAX_ERROR', 'CASE expression requires at least one WHEN ... THEN ... branch.', start.pos, 'CASE');
    }
    let elseBranch: ExprNode | undefined;
    if (this.isKeyword('ELSE')) {
      this.consume();
      elseBranch = this.parseOr();
    }
    this.expectKeyword('END');
    return { kind: 'case', branches, elseBranch, pos: start.pos };
  }

  private parseCast(): ExprNode {
    const start = this.expectKeyword('CAST');
    this.expect('LPAREN', 'Expected "(" after CAST');
    const arg = this.parseOr();
    this.expectKeyword('AS');
    const typeTok = this.expect('IDENT', 'Expected target type name in CAST(... AS type)');
    const mapped = CAST_TYPE_MAP[typeTok.value.toUpperCase()];
    if (!mapped) {
      throw new ExprSyntaxError(
        'INVALID_CAST_TYPE',
        `Unsupported CAST target type "${typeTok.value}". Allowed: STRING, INTEGER, DECIMAL, FLOAT, BOOLEAN, DATE, TIMESTAMP.`,
        typeTok.pos,
        typeTok.value
      );
    }
    this.expect('RPAREN', 'Expected ")" after CAST target type');
    return { kind: 'cast', arg, targetType: mapped, pos: start.pos };
  }

  // Support both EXTRACT(part, date_expr) AND standard SQL EXTRACT(YEAR FROM date_expr)
  private parseExtract(): ExprNode {
    const start = this.expectKeyword('EXTRACT');
    this.expect('LPAREN', 'Expected "(" after EXTRACT');
    const partTok = this.peek();
    let partNode: ExprNode;
    if (partTok.kind === 'STRING') {
      this.consume();
      partNode = { kind: 'literal', valueType: 'string', value: partTok.value.toLowerCase(), pos: partTok.pos };
    } else if (partTok.kind === 'IDENT' && !partTok.quoted) {
      this.consume();
      partNode = { kind: 'literal', valueType: 'string', value: partTok.value.toLowerCase(), pos: partTok.pos };
    } else {
      throw new ExprSyntaxError('SYNTAX_ERROR', 'EXTRACT requires a date part (year, month, day, quarter, week, dow, hour).', partTok.pos, partTok.value);
    }

    if (this.isKeyword('FROM') || this.peek().kind === 'COMMA') {
      this.consume();
    } else {
      throw new ExprSyntaxError('SYNTAX_ERROR', 'Expected FROM or "," inside EXTRACT(...).', this.peek().pos, this.peek().value);
    }
    const dateExpr = this.parseOr();
    this.expect('RPAREN', 'Expected ")" to close EXTRACT(...)');
    return { kind: 'call', fn: 'EXTRACT', args: [partNode, dateExpr], pos: start.pos };
  }
}

export function parseExpression(input: string): ExprNode {
  const tokens = tokenizeExpression(input);
  return new Parser(tokens).parse();
}

// ----------------------------------------------------------------------------
// 3. Type System, Function Registry & Static Validator
// ----------------------------------------------------------------------------

export function mapDuckDbType(duckType: string): ExpressionValueType {
  const t = (duckType || '').toUpperCase();
  if (/(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UINTEGER|UBIGINT)/i.test(t)) return 'integer';
  if (/(DECIMAL|NUMERIC)/i.test(t)) return 'decimal';
  if (/(DOUBLE|FLOAT|REAL)/i.test(t)) return 'float';
  if (/BOOL/i.test(t)) return 'boolean';
  if (/TIMESTAMP/i.test(t)) return 'timestamp';
  if (/DATE/i.test(t)) return 'date';
  if (/(VARCHAR|TEXT|STRING|CHAR)/i.test(t)) return 'string';
  return 'unknown';
}

function isNumericType(t: ExpressionValueType): boolean {
  return t === 'integer' || t === 'decimal' || t === 'float';
}

function isTemporalType(t: ExpressionValueType): boolean {
  return t === 'date' || t === 'timestamp';
}

function commonNumericType(a: ExpressionValueType, b: ExpressionValueType): ExpressionValueType {
  if (a === 'float' || b === 'float') return 'float';
  if (a === 'decimal' || b === 'decimal') return 'decimal';
  return 'integer';
}

function unifyTypes(a: ExpressionValueType, b: ExpressionValueType): ExpressionValueType | null {
  if (a === 'null') return b;
  if (b === 'null') return a;
  if (a === b) return a;
  if (isNumericType(a) && isNumericType(b)) return commonNumericType(a, b);
  if (isTemporalType(a) && isTemporalType(b)) return 'timestamp';
  return null;
}

const VALID_DATE_PARTS = new Set(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second', 'dow', 'doy']);

interface FunctionSpec {
  minArgs: number;
  maxArgs: number;
  validateAndInfer: (
    argTypes: ExpressionValueType[],
    args: ExprNode[],
    errors: ExpressionValidationError[],
    warnings: string[],
    pos: number
  ) => { type: ExpressionValueType; nullable: boolean };
}

const FUNCTION_REGISTRY: Record<string, FunctionSpec> = {
  // Conditional & Null handling
  IF: {
    minArgs: 3,
    maxArgs: 3,
    validateAndInfer: ([condT, trueT, falseT], _args, errors, _w, pos) => {
      if (condT !== 'boolean' && condT !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `IF() condition must be boolean, got "${condT}".`, position: pos });
      }
      const unified = unifyTypes(trueT, falseT);
      if (!unified) {
        errors.push({ code: 'TYPE_MISMATCH', message: `IF() branches have incompatible types "${trueT}" and "${falseT}".`, position: pos });
        return { type: 'unknown', nullable: true };
      }
      return { type: unified, nullable: true };
    }
  },
  COALESCE: {
    minArgs: 2,
    maxArgs: 16,
    validateAndInfer: (argTypes, _args, errors, _w, pos) => {
      let current: ExpressionValueType = 'null';
      for (const t of argTypes) {
        const next = unifyTypes(current, t);
        if (!next) {
          errors.push({ code: 'TYPE_MISMATCH', message: `COALESCE() arguments have incompatible types "${current}" and "${t}".`, position: pos });
          return { type: 'unknown', nullable: true };
        }
        current = next;
      }
      return { type: current, nullable: current === 'null' };
    }
  },
  NULLIF: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([a, b], _args, errors, _w, pos) => {
      const unified = unifyTypes(a, b);
      if (!unified) {
        errors.push({ code: 'TYPE_MISMATCH', message: `NULLIF() arguments must have compatible types, got "${a}" and "${b}".`, position: pos });
        return { type: 'unknown', nullable: true };
      }
      return { type: a === 'null' ? b : a, nullable: true };
    }
  },

  // Numeric functions
  ABS: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `ABS() requires a numeric argument, got "${t}".`, position: pos });
        return { type: 'unknown', nullable: true };
      }
      return { type: t, nullable: true };
    }
  },
  ROUND: {
    minArgs: 1,
    maxArgs: 2,
    validateAndInfer: (argTypes, _a, errors, _w, pos) => {
      if (!isNumericType(argTypes[0]) && argTypes[0] !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `ROUND() first argument must be numeric, got "${argTypes[0]}".`, position: pos });
      }
      if (argTypes.length === 2 && argTypes[1] !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `ROUND() precision argument must be integer, got "${argTypes[1]}".`, position: pos });
      }
      return { type: argTypes[0] === 'integer' ? 'integer' : 'float', nullable: true };
    }
  },
  FLOOR: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `FLOOR() requires a numeric argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  CEIL: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `CEIL() requires a numeric argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  POWER: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([a, b], _args, errors, _w, pos) => {
      if ((!isNumericType(a) && a !== 'null') || (!isNumericType(b) && b !== 'null')) {
        errors.push({ code: 'TYPE_MISMATCH', message: `POWER() requires two numeric arguments, got "${a}" and "${b}".`, position: pos });
      }
      return { type: 'float', nullable: true };
    }
  },
  SQRT: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, warnings, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `SQRT() requires a numeric argument, got "${t}".`, position: pos });
      }
      warnings.push('SQRT() guards negative inputs by returning NULL.');
      return { type: 'float', nullable: true };
    }
  },
  LOG: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, warnings, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `LOG() requires a numeric argument, got "${t}".`, position: pos });
      }
      warnings.push('LOG() guards non-positive inputs (<= 0) by returning NULL.');
      return { type: 'float', nullable: true };
    }
  },
  EXP: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isNumericType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `EXP() requires a numeric argument, got "${t}".`, position: pos });
      }
      return { type: 'float', nullable: true };
    }
  },

  // String functions
  TRIM: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (t !== 'string' && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `TRIM() requires a string argument, got "${t}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  LOWER: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (t !== 'string' && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `LOWER() requires a string argument, got "${t}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  UPPER: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (t !== 'string' && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `UPPER() requires a string argument, got "${t}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  LENGTH: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (t !== 'string' && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `LENGTH() requires a string argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  CONCAT: {
    minArgs: 2,
    maxArgs: 16,
    validateAndInfer: () => ({ type: 'string', nullable: false })
  },
  SUBSTRING: {
    minArgs: 2,
    maxArgs: 3,
    validateAndInfer: (argTypes, _a, errors, _w, pos) => {
      if (argTypes[0] !== 'string' && argTypes[0] !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `SUBSTRING() first argument must be string, got "${argTypes[0]}".`, position: pos });
      }
      if (argTypes[1] !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `SUBSTRING() start position must be integer, got "${argTypes[1]}".`, position: pos });
      }
      if (argTypes.length === 3 && argTypes[2] !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `SUBSTRING() length must be integer, got "${argTypes[2]}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  REPLACE: {
    minArgs: 3,
    maxArgs: 3,
    validateAndInfer: ([s, from, to], _a, errors, _w, pos) => {
      if ((s !== 'string' && s !== 'null') || from !== 'string' || to !== 'string') {
        errors.push({ code: 'TYPE_MISMATCH', message: `REPLACE() requires 3 string arguments, got (${s}, ${from}, ${to}).`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  LEFT: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([s, len], _a, errors, _w, pos) => {
      if (s !== 'string' && s !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `LEFT() first argument must be string, got "${s}".`, position: pos });
      }
      if (len !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `LEFT() count must be integer, got "${len}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },
  RIGHT: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([s, len], _a, errors, _w, pos) => {
      if (s !== 'string' && s !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `RIGHT() first argument must be string, got "${s}".`, position: pos });
      }
      if (len !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `RIGHT() count must be integer, got "${len}".`, position: pos });
      }
      return { type: 'string', nullable: true };
    }
  },

  // Date functions
  YEAR: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isTemporalType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `YEAR() requires a date/timestamp argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  MONTH: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isTemporalType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `MONTH() requires a date/timestamp argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  DAY: {
    minArgs: 1,
    maxArgs: 1,
    validateAndInfer: ([t], _a, errors, _w, pos) => {
      if (!isTemporalType(t) && t !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `DAY() requires a date/timestamp argument, got "${t}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  DATE_DIFF: {
    minArgs: 3,
    maxArgs: 3,
    validateAndInfer: ([unitT, startT, endT], args, errors, _w, pos) => {
      if (unitT !== 'string' || args[0].kind !== 'literal' || !VALID_DATE_PARTS.has(String(args[0].value).toLowerCase())) {
        errors.push({ code: 'INVALID_ARGUMENT', message: `DATE_DIFF() first argument must be a valid date unit string ('day', 'month', 'year', etc.).`, position: pos });
      }
      if ((!isTemporalType(startT) && startT !== 'null') || (!isTemporalType(endT) && endT !== 'null')) {
        errors.push({ code: 'TYPE_MISMATCH', message: `DATE_DIFF() start and end arguments must be date/timestamp, got "${startT}" and "${endT}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  },
  DATE_ADD: {
    minArgs: 3,
    maxArgs: 3,
    validateAndInfer: ([unitT, amtT, dateT], args, errors, _w, pos) => {
      if (unitT !== 'string' || args[0].kind !== 'literal' || !['day', 'week', 'month', 'year', 'hour', 'minute', 'second'].includes(String(args[0].value).toLowerCase())) {
        errors.push({ code: 'INVALID_ARGUMENT', message: `DATE_ADD() first argument must be a literal unit ('day', 'week', 'month', 'year', 'hour', 'minute', 'second').`, position: pos });
      }
      if (amtT !== 'integer') {
        errors.push({ code: 'TYPE_MISMATCH', message: `DATE_ADD() amount must be integer, got "${amtT}".`, position: pos });
      }
      if (!isTemporalType(dateT) && dateT !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `DATE_ADD() target must be date/timestamp, got "${dateT}".`, position: pos });
      }
      return { type: dateT === 'timestamp' ? 'timestamp' : 'date', nullable: true };
    }
  },
  DATE_TRUNC: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([unitT, dateT], args, errors, _w, pos) => {
      if (unitT !== 'string' || args[0].kind !== 'literal' || !VALID_DATE_PARTS.has(String(args[0].value).toLowerCase())) {
        errors.push({ code: 'INVALID_ARGUMENT', message: `DATE_TRUNC() first argument must be a valid date part literal ('day', 'week', 'month', 'quarter', 'year').`, position: pos });
      }
      if (!isTemporalType(dateT) && dateT !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `DATE_TRUNC() second argument must be date/timestamp, got "${dateT}".`, position: pos });
      }
      return { type: dateT === 'timestamp' ? 'timestamp' : 'date', nullable: true };
    }
  },
  EXTRACT: {
    minArgs: 2,
    maxArgs: 2,
    validateAndInfer: ([unitT, dateT], args, errors, _w, pos) => {
      if (unitT !== 'string' || args[0].kind !== 'literal' || !VALID_DATE_PARTS.has(String(args[0].value).toLowerCase())) {
        errors.push({ code: 'INVALID_ARGUMENT', message: `EXTRACT() part must be a valid date part ('year', 'quarter', 'month', 'week', 'day', 'dow', 'hour').`, position: pos });
      }
      if (!isTemporalType(dateT) && dateT !== 'null') {
        errors.push({ code: 'TYPE_MISMATCH', message: `EXTRACT() requires a date/timestamp argument, got "${dateT}".`, position: pos });
      }
      return { type: 'integer', nullable: true };
    }
  }
};

export interface SchemaColumnMap {
  [colName: string]: ExpressionValueType;
}

export function buildSchemaColumnMap(columns: { name: string; type: string }[]): SchemaColumnMap {
  const map: SchemaColumnMap = {};
  for (const c of columns) {
    map[c.name] = mapDuckDbType(c.type);
  }
  return map;
}

function resolveColumnInSchema(name: string, schema: SchemaColumnMap): { canonical: string; type: ExpressionValueType } | null {
  if (Object.prototype.hasOwnProperty.call(schema, name)) {
    return { canonical: name, type: schema[name] };
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(schema)) {
    if (k.toLowerCase() === lower) return { canonical: k, type: v };
  }
  return null;
}

// ----------------------------------------------------------------------------
// 4. AST Validation, Type Inference, Dependency Extraction & DuckDB Compilation
// ----------------------------------------------------------------------------

function duckCastType(t: ExpressionValueType): string {
  switch (t) {
    case 'string': return 'VARCHAR';
    case 'integer': return 'BIGINT';
    case 'decimal': return 'DECIMAL(18, 4)';
    case 'float': return 'DOUBLE';
    case 'boolean': return 'BOOLEAN';
    case 'date': return 'DATE';
    case 'timestamp': return 'TIMESTAMP';
    default: return 'VARCHAR';
  }
}

export function validateAndCompileExpression(
  expression: string,
  schema: SchemaColumnMap
): ExpressionValidationResult {
  const errors: ExpressionValidationError[] = [];
  const warnings: string[] = [];
  const referencedSet = new Set<string>();

  let ast: ExprNode;
  try {
    ast = parseExpression(expression);
  } catch (err) {
    if (err instanceof ExprSyntaxError) {
      errors.push({ code: err.code, message: err.message, position: err.position, token: err.token });
    } else {
      errors.push({ code: 'PARSE_ERROR', message: err instanceof Error ? err.message : String(err) });
    }
    return {
      valid: false,
      normalizedExpression: expression.trim(),
      inferredType: 'unknown',
      nullable: true,
      referencedColumns: [],
      warnings,
      errors
    };
  }

  let nodeCount = 0;

  const analyze = (node: ExprNode, depth: number): { type: ExpressionValueType; nullable: boolean; sql: string; norm: string } => {
    nodeCount++;
    if (nodeCount > MAX_AST_NODES) {
      errors.push({ code: 'COMPLEXITY_LIMIT', message: `Expression exceeds maximum complexity (${MAX_AST_NODES} AST nodes).`, position: node.pos });
      return { type: 'unknown', nullable: true, sql: 'NULL', norm: '' };
    }
    if (depth > MAX_AST_DEPTH) {
      errors.push({ code: 'DEPTH_LIMIT', message: `Expression exceeds maximum nesting depth (${MAX_AST_DEPTH}).`, position: node.pos });
      return { type: 'unknown', nullable: true, sql: 'NULL', norm: '' };
    }

    switch (node.kind) {
      case 'literal': {
        if (node.valueType === 'null') return { type: 'null', nullable: true, sql: 'NULL', norm: 'NULL' };
        if (node.valueType === 'boolean') {
          const s = node.value ? 'TRUE' : 'FALSE';
          return { type: 'boolean', nullable: false, sql: s, norm: s };
        }
        if (node.valueType === 'string') {
          const lit = escapeSqlLiteral(String(node.value));
          return { type: 'string', nullable: false, sql: lit, norm: lit };
        }
        const s = String(node.value);
        return { type: node.valueType, nullable: false, sql: s, norm: s };
      }

      case 'column': {
        const resolved = resolveColumnInSchema(node.name, schema);
        if (!resolved) {
          errors.push({
            code: 'MISSING_COLUMN',
            message: `Referenced column "${node.name}" does not exist in table schema.`,
            position: node.pos,
            token: node.name
          });
          return { type: 'unknown', nullable: true, sql: quoteIdent(node.name), norm: quoteIdent(node.name) };
        }
        referencedSet.add(resolved.canonical);
        return { type: resolved.type, nullable: true, sql: quoteIdent(resolved.canonical), norm: quoteIdent(resolved.canonical) };
      }

      case 'unary': {
        const inner = analyze(node.arg, depth + 1);
        if (node.op === 'NOT') {
          if (inner.type !== 'boolean' && inner.type !== 'null') {
            errors.push({ code: 'TYPE_MISMATCH', message: `NOT requires a boolean operand, got "${inner.type}".`, position: node.pos });
          }
          return { type: 'boolean', nullable: inner.nullable, sql: `(NOT (${inner.sql}))`, norm: `NOT (${inner.norm})` };
        }
        if (!isNumericType(inner.type) && inner.type !== 'null') {
          errors.push({ code: 'TYPE_MISMATCH', message: `Unary "${node.op}" requires a numeric operand, got "${inner.type}".`, position: node.pos });
        }
        return { type: inner.type, nullable: inner.nullable, sql: `(${node.op}(${inner.sql}))`, norm: `${node.op}${inner.norm}` };
      }

      case 'is_null': {
        const inner = analyze(node.arg, depth + 1);
        const kw = node.negated ? 'IS NOT NULL' : 'IS NULL';
        return { type: 'boolean', nullable: false, sql: `((${inner.sql}) ${kw})`, norm: `(${inner.norm} ${kw})` };
      }

      case 'cast': {
        const inner = analyze(node.arg, depth + 1);
        const sqlType = duckCastType(node.targetType);
        return {
          type: node.targetType,
          nullable: true,
          sql: `TRY_CAST(${inner.sql} AS ${sqlType})`,
          norm: `CAST(${inner.norm} AS ${node.targetType.toUpperCase()})`
        };
      }

      case 'binary': {
        const l = analyze(node.left, depth + 1);
        const r = analyze(node.right, depth + 1);
        const op = node.op;

        if (op === 'AND' || op === 'OR') {
          if ((l.type !== 'boolean' && l.type !== 'null') || (r.type !== 'boolean' && r.type !== 'null')) {
            errors.push({ code: 'TYPE_MISMATCH', message: `Logical "${op}" requires boolean operands, got "${l.type}" and "${r.type}".`, position: node.pos });
          }
          return { type: 'boolean', nullable: l.nullable || r.nullable, sql: `((${l.sql}) ${op} (${r.sql}))`, norm: `(${l.norm} ${op} ${r.norm})` };
        }

        if (op === '=' || op === '!=' || op === '>' || op === '<' || op === '>=' || op === '<=') {
          const unified = unifyTypes(l.type, r.type);
          if (!unified && l.type !== 'unknown' && r.type !== 'unknown') {
            errors.push({ code: 'TYPE_MISMATCH', message: `Cannot compare "${l.type}" and "${r.type}" with "${op}". Use explicit CAST().`, position: node.pos });
          }
          const sqlOp = op === '!=' ? '<>' : op;
          return { type: 'boolean', nullable: l.nullable || r.nullable, sql: `((${l.sql}) ${sqlOp} (${r.sql}))`, norm: `(${l.norm} ${op} ${r.norm})` };
        }

        // Arithmetic operators: +, -, *, /, %
        if ((!isNumericType(l.type) && l.type !== 'null') || (!isNumericType(r.type) && r.type !== 'null')) {
          errors.push({
            code: 'TYPE_MISMATCH',
            message: `Arithmetic "${op}" requires numeric operands, got "${l.type}" and "${r.type}". Use CONCAT() for strings or CAST() for conversions.`,
            position: node.pos
          });
          return { type: 'unknown', nullable: true, sql: 'NULL', norm: `(${l.norm} ${op} ${r.norm})` };
        }

        if (op === '/' || op === '%') {
          if (node.right.kind === 'literal' && Number(node.right.value) === 0) {
            warnings.push('Literal division/modulo by zero detected; safe NULLIF guard will return NULL.');
          } else {
            warnings.push(`Division/modulo "${op}" is protected with NULLIF(divisor, 0) to return NULL on zero.`);
          }
          const sqlExpr =
            op === '/'
              ? `(CAST(${l.sql} AS DOUBLE) / NULLIF(CAST(${r.sql} AS DOUBLE), 0))`
              : `((${l.sql}) % NULLIF((${r.sql}), 0))`;
          return {
            type: op === '/' ? 'float' : commonNumericType(l.type, r.type),
            nullable: true,
            sql: sqlExpr,
            norm: `(${l.norm} ${op} ${r.norm})`
          };
        }

        const outType = commonNumericType(l.type, r.type);
        return {
          type: outType,
          nullable: l.nullable || r.nullable,
          sql: `((${l.sql}) ${op} (${r.sql}))`,
          norm: `(${l.norm} ${op} ${r.norm})`
        };
      }

      case 'case': {
        let outType: ExpressionValueType = 'null';
        const branchSqls: string[] = [];
        const branchNorms: string[] = [];
        for (const br of node.branches) {
          const w = analyze(br.when, depth + 1);
          const th = analyze(br.then, depth + 1);
          if (w.type !== 'boolean' && w.type !== 'null') {
            errors.push({ code: 'TYPE_MISMATCH', message: `CASE WHEN condition must be boolean, got "${w.type}".`, position: br.when.pos });
          }
          const next = unifyTypes(outType, th.type);
          if (!next) {
            errors.push({ code: 'TYPE_MISMATCH', message: `CASE THEN branches have incompatible types "${outType}" and "${th.type}".`, position: br.then.pos });
          } else {
            outType = next;
          }
          branchSqls.push(`WHEN (${w.sql}) THEN (${th.sql})`);
          branchNorms.push(`WHEN ${w.norm} THEN ${th.norm}`);
        }
        let elseSql = '';
        let elseNorm = '';
        let nullable = true;
        if (node.elseBranch) {
          const el = analyze(node.elseBranch, depth + 1);
          const next = unifyTypes(outType, el.type);
          if (!next) {
            errors.push({ code: 'TYPE_MISMATCH', message: `CASE ELSE type "${el.type}" is incompatible with THEN type "${outType}".`, position: node.elseBranch.pos });
          } else {
            outType = next;
          }
          elseSql = ` ELSE (${el.sql})`;
          elseNorm = ` ELSE ${el.norm}`;
          nullable = el.nullable;
        }
        return {
          type: outType,
          nullable,
          sql: `(CASE ${branchSqls.join(' ')}${elseSql} END)`,
          norm: `CASE ${branchNorms.join(' ')}${elseNorm} END`
        };
      }

      case 'call': {
        const spec = FUNCTION_REGISTRY[node.fn];
        if (!spec) {
          errors.push({
            code: 'UNSUPPORTED_FUNCTION',
            message: `Function "${node.fn}()" is not supported or not permitted in the safe expression language.`,
            position: node.pos,
            token: node.fn
          });
          return { type: 'unknown', nullable: true, sql: 'NULL', norm: `${node.fn}()` };
        }
        if (node.args.length < spec.minArgs || node.args.length > spec.maxArgs) {
          errors.push({
            code: 'INVALID_ARITY',
            message: `Function ${node.fn}() expects ${spec.minArgs === spec.maxArgs ? spec.minArgs : `${spec.minArgs}..${spec.maxArgs}`} argument(s), got ${node.args.length}.`,
            position: node.pos,
            token: node.fn
          });
          return { type: 'unknown', nullable: true, sql: 'NULL', norm: `${node.fn}()` };
        }

        const evaluated = node.args.map((a) => analyze(a, depth + 1));
        const inferred = spec.validateAndInfer(
          evaluated.map((e) => e.type),
          node.args,
          errors,
          warnings,
          node.pos
        );

        const sqlArgs = evaluated.map((e) => e.sql);
        const norm = `${node.fn}(${evaluated.map((e) => e.norm).join(', ')})`;

        // Compile each function to exact DuckDB SQL
        let sql: string;
        switch (node.fn) {
          case 'IF':
            sql = `(CASE WHEN (${sqlArgs[0]}) THEN (${sqlArgs[1]}) ELSE (${sqlArgs[2]}) END)`;
            break;
          case 'SQRT':
            sql = `(CASE WHEN (${sqlArgs[0]}) >= 0 THEN SQRT(CAST(${sqlArgs[0]} AS DOUBLE)) ELSE NULL END)`;
            break;
          case 'LOG':
            sql = `(CASE WHEN (${sqlArgs[0]}) > 0 THEN LN(CAST(${sqlArgs[0]} AS DOUBLE)) ELSE NULL END)`;
            break;
          case 'DATE_DIFF':
            sql = `DATEDIFF(${sqlArgs[0]}, CAST(${sqlArgs[1]} AS TIMESTAMP), CAST(${sqlArgs[2]} AS TIMESTAMP))`;
            break;
          case 'DATE_ADD': {
            const unit = node.args[0].kind === 'literal' ? String(node.args[0].value).toUpperCase() : 'DAY';
            sql = `(CAST(${sqlArgs[2]} AS TIMESTAMP) + (${sqlArgs[1]}) * INTERVAL 1 ${unit})`;
            break;
          }
          case 'DATE_TRUNC':
            sql = `DATE_TRUNC(${sqlArgs[0]}, CAST(${sqlArgs[1]} AS TIMESTAMP))`;
            break;
          case 'EXTRACT': {
            const part = node.args[0].kind === 'literal' ? String(node.args[0].value).toUpperCase() : 'YEAR';
            sql = `CAST(EXTRACT(${part} FROM CAST(${sqlArgs[1]} AS TIMESTAMP)) AS BIGINT)`;
            break;
          }
          case 'YEAR':
          case 'MONTH':
          case 'DAY':
            sql = `CAST(EXTRACT(${node.fn} FROM CAST(${sqlArgs[0]} AS TIMESTAMP)) AS BIGINT)`;
            break;
          case 'FLOOR':
          case 'CEIL':
            sql = `CAST(${node.fn}(CAST(${sqlArgs[0]} AS DOUBLE)) AS BIGINT)`;
            break;
          default:
            sql = `${node.fn}(${sqlArgs.join(', ')})`;
        }

        return { type: inferred.type, nullable: inferred.nullable, sql, norm };
      }
    }
  };

  const res = analyze(ast, 1);
  const uniqueWarnings = Array.from(new Set(warnings));

  return {
    valid: errors.length === 0,
    normalizedExpression: res.norm || expression.trim(),
    inferredType: res.type,
    nullable: res.nullable,
    referencedColumns: Array.from(referencedSet),
    compiledSql: errors.length === 0 ? res.sql : undefined,
    warnings: uniqueWarnings,
    errors
  };
}

// ----------------------------------------------------------------------------
// 5. Multi-Column Dependency Graph & Circular Dependency Detection
// ----------------------------------------------------------------------------

export interface CalculatedColumnDef {
  name: string;
  expression: string;
}

export interface DependencyGraphAnalysis {
  valid: boolean;
  evaluationOrder: string[];
  dependencies: Record<string, string[]>;
  inferredTypes: Record<string, ExpressionValueType>;
  errors: ExpressionValidationError[];
}

export function analyzeCalculatedColumnDependencies(
  definitions: CalculatedColumnDef[],
  baseColumns: { name: string; type: string }[]
): DependencyGraphAnalysis {
  const errors: ExpressionValidationError[] = [];
  const baseMap = buildSchemaColumnMap(baseColumns);
  const seenNames = new Set<string>();
  const defMap = new Map<string, CalculatedColumnDef>();

  for (const d of definitions) {
    const clean = d.name.trim();
    const lower = clean.toLowerCase();
    if (!clean) {
      errors.push({ code: 'EMPTY_COLUMN_NAME', message: 'Calculated column name cannot be empty.' });
      continue;
    }
    if (seenNames.has(lower)) {
      errors.push({ code: 'DUPLICATE_COLUMN', message: `Duplicate calculated column name "${clean}".` });
      continue;
    }
    seenNames.add(lower);
    defMap.set(lower, { name: clean, expression: d.expression });
  }

  // Extract raw AST column references for every definition
  const rawDeps = new Map<string, string[]>();
  const knownCols = new Set<string>([...Object.keys(baseMap).map((k) => k.toLowerCase()), ...defMap.keys()]);

  for (const [lower, def] of defMap.entries()) {
    try {
      const ast = parseExpression(def.expression);
      const refs = new Set<string>();
      const walk = (n: ExprNode) => {
        if (n.kind === 'column') refs.add(n.name);
        else if (n.kind === 'unary' || n.kind === 'is_null' || n.kind === 'cast') walk(n.arg);
        else if (n.kind === 'binary') {
          walk(n.left);
          walk(n.right);
        } else if (n.kind === 'call') n.args.forEach(walk);
        else if (n.kind === 'case') {
          n.branches.forEach((b) => {
            walk(b.when);
            walk(b.then);
          });
          if (n.elseBranch) walk(n.elseBranch);
        }
      };
      walk(ast);
      const refArr = Array.from(refs);
      rawDeps.set(lower, refArr);
      for (const r of refArr) {
        if (!knownCols.has(r.toLowerCase())) {
          errors.push({ code: 'MISSING_COLUMN', message: `Column "${def.name}" references unknown column "${r}".` });
        }
      }
    } catch (err) {
      errors.push({
        code: 'PARSE_ERROR',
        message: `Column "${def.name}" has syntax error: ${err instanceof Error ? err.message : String(err)}`
      });
      rawDeps.set(lower, []);
    }
  }

  // Kahn's topological sort over calculated columns to detect cycles
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const lower of defMap.keys()) {
    inDegree.set(lower, 0);
    adj.set(lower, []);
  }
  for (const [lower, refs] of rawDeps.entries()) {
    for (const r of refs) {
      const rLow = r.toLowerCase();
      if (defMap.has(rLow)) {
        adj.get(rLow)!.push(lower);
        inDegree.set(lower, (inDegree.get(lower) || 0) + 1);
      }
    }
  }

  const queue: string[] = [];
  for (const [lower, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(lower);
  }
  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(defMap.get(cur)!.name);
    for (const nxt of adj.get(cur) || []) {
      const d = (inDegree.get(nxt) || 1) - 1;
      inDegree.set(nxt, d);
      if (d === 0) queue.push(nxt);
    }
  }

  if (order.length < defMap.size) {
    const cycleNodes = [...defMap.keys()].filter((k) => (inDegree.get(k) || 0) > 0).map((k) => defMap.get(k)!.name);
    errors.push({
      code: 'CIRCULAR_DEPENDENCY',
      message: `Circular dependency detected among calculated columns: ${cycleNodes.join(' -> ')}.`
    });
  }

  // Type-check in topological order so downstream columns see upstream inferred types
  const rollingSchema: SchemaColumnMap = { ...baseMap };
  const dependencies: Record<string, string[]> = {};
  const inferredTypes: Record<string, ExpressionValueType> = {};

  for (const colName of order) {
    const def = defMap.get(colName.toLowerCase())!;
    const check = validateAndCompileExpression(def.expression, rollingSchema);
    dependencies[colName] = check.referencedColumns;
    inferredTypes[colName] = check.inferredType;
    if (!check.valid) {
      for (const e of check.errors) {
        errors.push({ ...e, message: `[${colName}] ${e.message}` });
      }
    } else {
      rollingSchema[colName] = check.inferredType;
    }
  }

  return {
    valid: errors.length === 0,
    evaluationOrder: order,
    dependencies,
    inferredTypes,
    errors
  };
}

// ----------------------------------------------------------------------------
// 6. Real-Data Expression Preview (Explicit Exact vs Sampled)
// ----------------------------------------------------------------------------

export async function previewExpressionOnTable(
  workspaceId: string,
  tableName: string,
  outputColumnName: string,
  expression: string,
  options: { sampleLimit?: number; exactThreshold?: number } = {}
): Promise<ExpressionPreviewResult> {
  const started = performance.now();
  const qt = quoteIdent(tableName);
  const sampleLimit = Math.min(100, Math.max(1, options.sampleLimit ?? 25));
  const exactThreshold = options.exactThreshold ?? 250_000;

  const desc = await runRawSql(workspaceId, `DESCRIBE ${qt}`, { maxRows: 1000 });
  const schemaCols = desc.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
  const schemaMap = buildSchemaColumnMap(schemaCols);
  const validation = validateAndCompileExpression(expression, schemaMap);

  const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qt}`, { maxRows: 1 });
  const totalRows = Number(cntRes.rows[0]?.cnt ?? 0);

  if (!validation.valid || !validation.compiledSql) {
    return {
      ...validation,
      tableName,
      outputColumnName,
      mode: 'exact',
      totalRows,
      evaluatedRows: 0,
      nullCount: 0,
      nullPercent: 0,
      sampleRows: [],
      executionMs: Math.round((performance.now() - started) * 10) / 10
    };
  }

  const mode: ProfileComputationMode = totalRows > exactThreshold ? 'sampled' : 'exact';
  const srcCte =
    mode === 'sampled'
      ? `WITH _src AS (SELECT * FROM ${qt} USING SAMPLE 50000 ROWS)`
      : `WITH _src AS (SELECT * FROM ${qt})`;

  const compiled = validation.compiledSql;
  try {
    const aggRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT
         COUNT(*) AS eval_cnt,
         COUNT(*) FILTER (WHERE (${compiled}) IS NULL) AS null_cnt
       FROM _src`,
      { maxRows: 1 }
    );
    const evaluatedRows = Number(aggRes.rows[0]?.eval_cnt ?? 0);
    const nullCount = Number(aggRes.rows[0]?.null_cnt ?? 0);
    const nullPercent = evaluatedRows > 0 ? Math.round((nullCount / evaluatedRows) * 10000) / 100 : 0;

    const inputCols = validation.referencedColumns.length > 0
      ? validation.referencedColumns.slice(0, 8)
      : schemaCols.slice(0, 4).map((c) => c.name);
    const selectInputs = inputCols.map((c) => quoteIdent(c)).join(', ');

    const sampleRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT ${selectInputs}${selectInputs ? ', ' : ''}(${compiled}) AS _wt_expr_out
       FROM _src
       LIMIT ${sampleLimit}`,
      { maxRows: sampleLimit }
    );

    const sampleRows = sampleRes.rows.map((r) => {
      const input: Record<string, unknown> = {};
      for (const c of inputCols) input[c] = r[c];
      return { input, output: r._wt_expr_out };
    });

    return {
      ...validation,
      tableName,
      outputColumnName,
      mode,
      totalRows,
      evaluatedRows,
      nullCount,
      nullPercent,
      sampleRows,
      executionMs: Math.round((performance.now() - started) * 10) / 10
    };
  } catch (err) {
    return {
      ...validation,
      valid: false,
      errors: [
        ...validation.errors,
        { code: 'EXECUTION_ERROR', message: err instanceof Error ? err.message : String(err) }
      ],
      tableName,
      outputColumnName,
      mode,
      totalRows,
      evaluatedRows: 0,
      nullCount: 0,
      nullPercent: 0,
      sampleRows: [],
      executionMs: Math.round((performance.now() - started) * 10) / 10
    };
  }
}
