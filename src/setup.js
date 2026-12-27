// First-run questions. Fixed, so they cost nothing and behave the same every time.
import { ensureMemory, setProfileFields } from './memory.js';

const QUESTIONS = [
  ['user', 'Name', 'What is your name?'],
  ['user', 'Call me', 'What should I call you?'],
  ['user', 'Age', 'How old are you?'],
  ['user', 'Class or work', 'What class are you in, or what do you do?'],
  ['user', 'Interests', 'What are your interests?'],
  ['soul', 'Atlas is to the user', 'What am I to you? (assistant, coding partner, tutor, ...)'],
  ['soul', 'Atlas should sound', 'How should I sound? (formal, casual, ...)'],
  ['preferences', 'Reply style', 'How do you like answers? (short, detailed, ...)'],
];

// ask(question) resolves to the typed line, or null if input ended.
export async function runSetup(ask) {
  ensureMemory();
  console.log('Quick setup. Press Enter to skip any question, or type "skip" to skip the rest.\n');
  for (const [target, key, question] of QUESTIONS) {
    const answer = await ask(question);
    if (answer === null || /^\/?skip$/i.test(answer.trim())) break;
    try {
      setProfileFields(target, { [key]: answer });
    } catch (err) {
      console.log(`! Not saved: ${err.message}`);
    }
  }
  console.log('\nSaved. Change it any time with /setup, /memory and /forget.\n');
}
