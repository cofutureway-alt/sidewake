/* Copies text. Browsers offer the clipboard only over HTTPS and on localhost, and a
   server at home is often opened over plain HTTP, so there is a second way. */
export async function copyText(text: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // refused: try the other way
    }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;opacity:0';
  // A modal dialog makes everything outside of it inert, so the field goes inside.
  const home = document.querySelector('dialog[open]') ?? document.body;
  home.append(field);
  field.select();
  const done = document.execCommand('copy');
  field.remove();
  return done;
}
