// Basic terminal look: colours, boxes and a spinner. No libraries.
// Colours and animation switch off when output is piped or NO_COLOR is set.
const fancy = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code) => (s) => (fancy ? `\x1b[${code}m${s}\x1b[0m` : String(s));

export const gold = paint('38;5;178');
export const dim = paint('2');
export const bold = paint('1');
export const green = paint('32');
export const red = paint('31');
export const cyan = paint('36');

// Strip terminal control codes from model or file text, so output cannot hide or
// rewrite what an approval box shows.
export const safe = (s) => String(s ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

let timer = null;
export function stopSpinner() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  process.stdout.write('\r\x1b[2K');
}

export function startSpinner(label) {
  stopSpinner();
  if (!fancy) {
    process.stdout.write(`  … ${label}\n`);
    return;
  }
  const frames = '|/-\\';
  let i = 0;
  timer = setInterval(() => {
    process.stdout.write(`\r\x1b[2K  ${gold(frames[i++ % frames.length])} ${dim(label)}`);
  }, 100);
}

export function box(title, body) {
  console.log(`\n  ${gold('┌─')} ${bold(title)}`);
  for (const line of safe(body).split('\n')) console.log(`  ${gold('│')} ${line}`);
  console.log(`  ${gold('└─')}`);
}

export function banner() {
  console.log(`\n  ${gold(bold('A T L A S'))}  ${dim('UZU_BUILDZ · phase 4 · /help for commands')}\n`);
}
