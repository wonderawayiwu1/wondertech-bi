export interface ChatComposerKeyEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
  preventDefault: () => void;
}

/**
 * Standardized multi-line chat composer keyboard behavior:
 * - Enter (without Shift, not IME composing) => submit message (if non-empty and not busy)
 * - Shift + Enter => insert newline (never submits)
 * - Ctrl/Cmd + Enter => submit message (if non-empty and not busy)
 * - Prevents duplicate sends while busy
 */
export function handleChatComposerKeyDown(
  e: ChatComposerKeyEvent,
  options: {
    value: string;
    busy: boolean;
    onSubmit: () => void;
  }
): 'submit' | 'newline' | 'ignore' {
  // Ignore IME composition (CJK / accented input)
  if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) {
    return 'ignore';
  }
  if (e.key !== 'Enter') {
    return 'ignore';
  }
  // Shift + Enter MUST insert a newline, never submit. Do NOT preventDefault:
  // the textarea inserts the newline natively, keeping the caret, undo history
  // and selection replacement correct.
  if (e.shiftKey) {
    return 'newline';
  }
  // Plain Enter or Ctrl/Cmd + Enter submits
  e.preventDefault();
  if (options.busy || !options.value.trim()) {
    return 'ignore';
  }
  options.onSubmit();
  return 'submit';
}

/**
 * Single-line <input> fields that run an action on Enter.
 * Returns true only for a plain Enter (no Shift, not IME composing).
 */
export function isPlainEnter(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean } }): boolean {
  if (e.key !== 'Enter' || e.shiftKey) return false;
  if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return false;
  return true;
}
