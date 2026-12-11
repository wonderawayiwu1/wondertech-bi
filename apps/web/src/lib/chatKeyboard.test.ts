import { describe, expect, it } from 'vitest';
import { handleChatComposerKeyDown, isPlainEnter, type ChatComposerKeyEvent } from './chatKeyboard';

function press(init: Partial<ChatComposerKeyEvent>, value = 'hello', busy = false) {
  let prevented = 0;
  let submitted = 0;
  const result = handleChatComposerKeyDown(
    { key: 'Enter', shiftKey: false, preventDefault: () => { prevented++; }, ...init },
    { value, busy, onSubmit: () => { submitted++; } }
  );
  return { result, prevented, submitted };
}

describe('handleChatComposerKeyDown', () => {
  it('Shift+Enter leaves the newline to the textarea: no submit, no preventDefault', () => {
    expect(press({ shiftKey: true })).toEqual({ result: 'newline', prevented: 0, submitted: 0 });
  });
  it('Enter submits a non-empty message and stops the native newline', () => {
    expect(press({})).toEqual({ result: 'submit', prevented: 1, submitted: 1 });
  });
  it('Ctrl+Enter also submits', () => {
    expect(press({ ctrlKey: true }).submitted).toBe(1);
  });
  it('does not send while busy (no duplicate sends)', () => {
    expect(press({}, 'hello', true)).toMatchObject({ result: 'ignore', submitted: 0 });
  });
  it('does not send an empty or whitespace-only message', () => {
    expect(press({}, '   ')).toMatchObject({ result: 'ignore', submitted: 0 });
  });
  it('ignores Enter during IME composition (event flag, React nativeEvent, keyCode 229)', () => {
    expect(press({ isComposing: true }).result).toBe('ignore');
    expect(press({ nativeEvent: { isComposing: true } }).result).toBe('ignore');
    expect(press({ keyCode: 229 }).result).toBe('ignore');
  });
  it('ignores other keys', () => {
    expect(press({ key: 'a' })).toEqual({ result: 'ignore', prevented: 0, submitted: 0 });
  });
});

describe('isPlainEnter', () => {
  it('is true only for Enter without Shift and outside IME composition', () => {
    expect(isPlainEnter({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(isPlainEnter({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(isPlainEnter({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true } })).toBe(false);
    expect(isPlainEnter({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe(false);
    expect(isPlainEnter({ key: 'Tab', shiftKey: false })).toBe(false);
  });
});
