import Swal from 'sweetalert2';

function isDark(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

function baseTheme() {
  const dark = isDark();
  return {
    background: dark ? '#0f172a' : '#ffffff',
    color: dark ? '#f8fafc' : '#0f172a',
    confirmButtonColor: '#4f46e5',
    cancelButtonColor: dark ? '#334155' : '#94a3b8',
    customClass: {
      popup: 'rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-2xl',
      title: 'font-display text-lg font-bold',
      confirmButton: 'rounded-xl px-5 py-2 text-xs font-semibold',
      cancelButton: 'rounded-xl px-5 py-2 text-xs font-semibold',
      input: 'rounded-xl text-sm'
    }
  };
}

export async function swalConfirm(
  title: string,
  text?: string,
  options?: { confirmText?: string; danger?: boolean }
): Promise<boolean> {
  const res = await Swal.fire({
    ...baseTheme(),
    icon: options?.danger ? 'warning' : 'question',
    title,
    text,
    showCancelButton: true,
    confirmButtonText: options?.confirmText || (options?.danger ? 'Yes, delete' : 'Confirm'),
    confirmButtonColor: options?.danger ? '#e11d48' : '#4f46e5',
    cancelButtonText: 'Cancel',
    reverseButtons: true
  });
  return Boolean(res.isConfirmed);
}

export async function swalPrompt(
  title: string,
  options?: { text?: string; defaultValue?: string; placeholder?: string; confirmText?: string }
): Promise<string | null> {
  const res = await Swal.fire({
    ...baseTheme(),
    title,
    text: options?.text,
    input: 'text',
    inputValue: options?.defaultValue ?? '',
    inputPlaceholder: options?.placeholder || '',
    showCancelButton: true,
    confirmButtonText: options?.confirmText || 'Apply',
    cancelButtonText: 'Cancel',
    reverseButtons: true
  });
  if (!res.isConfirmed) return null;
  return typeof res.value === 'string' ? res.value : String(res.value ?? '');
}

export async function swalDualPrompt(
  title: string,
  labelA: string,
  labelB: string,
  defaults?: { a?: string; b?: string; placeholderA?: string; placeholderB?: string; confirmText?: string }
): Promise<{ a: string; b: string } | null> {
  const dark = isDark();
  const inputBg = dark ? '#020617' : '#f8fafc';
  const inputBorder = dark ? '#334155' : '#cbd5e1';
  const inputColor = dark ? '#f8fafc' : '#0f172a';
  const res = await Swal.fire({
    ...baseTheme(),
    title,
    html: `
      <div style="text-align:left;display:flex;flex-direction:column;gap:10px;margin-top:6px;">
        <label style="font-size:12px;font-weight:600;">${labelA}
          <input id="wt-swal-a" value="${(defaults?.a || '').replace(/"/g, '&quot;')}" placeholder="${(defaults?.placeholderA || '').replace(/"/g, '&quot;')}" style="width:100%;margin-top:4px;padding:8px 10px;border-radius:10px;border:1px solid ${inputBorder};background:${inputBg};color:${inputColor};font-size:13px;" />
        </label>
        <label style="font-size:12px;font-weight:600;">${labelB}
          <input id="wt-swal-b" value="${(defaults?.b || '').replace(/"/g, '&quot;')}" placeholder="${(defaults?.placeholderB || '').replace(/"/g, '&quot;')}" style="width:100%;margin-top:4px;padding:8px 10px;border-radius:10px;border:1px solid ${inputBorder};background:${inputBg};color:${inputColor};font-size:13px;" />
        </label>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: defaults?.confirmText || 'Apply',
    cancelButtonText: 'Cancel',
    reverseButtons: true,
    preConfirm: () => {
      const a = (document.getElementById('wt-swal-a') as HTMLInputElement | null)?.value ?? '';
      const b = (document.getElementById('wt-swal-b') as HTMLInputElement | null)?.value ?? '';
      return { a, b };
    }
  });
  if (!res.isConfirmed || !res.value) return null;
  return res.value as { a: string; b: string };
}

export function swalToast(title: string, icon: 'success' | 'info' | 'warning' | 'error' = 'success'): void {
  const dark = isDark();
  void Swal.fire({
    toast: true,
    position: 'top-end',
    icon,
    title,
    showConfirmButton: false,
    timer: 2600,
    timerProgressBar: true,
    background: dark ? '#0f172a' : '#ffffff',
    color: dark ? '#f8fafc' : '#0f172a'
  });
}

export async function swalInfo(title: string, text: string, icon: 'success' | 'info' | 'warning' | 'error' = 'info'): Promise<void> {
  await Swal.fire({
    ...baseTheme(),
    icon,
    title,
    text,
    confirmButtonText: 'OK'
  });
}
