// Asks you several questions at once, answered by ticking boxes.
const TYPES = ['single', 'multiple', 'text'];

export const schema = {
  type: 'function',
  function: {
    name: 'ask_user',
    description:
      'Ask the user questions in a form with radio buttons and checkboxes. Use it when they want to plan something, ' +
      'ask you to ask questions, or the request is too vague to do well. Send all questions in one call (usually 5 to 10). ' +
      'The user can also type their own answer, so do not add an "Other" option.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short heading for the form.' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string' },
              type: { type: 'string', enum: TYPES, description: 'single = pick one, multiple = pick any, text = free text.' },
              options: { type: 'array', items: { type: 'string' }, description: '2 to 6 choices for single or multiple.' },
            },
            required: ['question', 'type'],
          },
        },
      },
      required: ['questions'],
    },
  },
};

const line = (s, max) => String(s).replace(/\s+/g, ' ').trim().slice(0, max);

// Turns what the model sent into a form that is safe to show, or explains what is wrong.
export function normalize({ title, questions }) {
  if (!Array.isArray(questions) || !questions.length || questions.length > 10) {
    throw new Error('questions must be a list of 1 to 10');
  }
  return {
    title: line(title || 'A few questions', 100),
    questions: questions.map((q) => {
      if (typeof q?.question !== 'string' || !q.question.trim()) throw new Error('every question needs text');
      if (!TYPES.includes(q.type)) throw new Error('type must be single, multiple or text');
      const options =
        q.type === 'text'
          ? []
          : [...new Set((Array.isArray(q.options) ? q.options : []).map((o) => line(o, 150)).filter((o) => o && !/^other\b/i.test(o)))];
      if (q.type !== 'text' && (options.length < 2 || options.length > 8)) {
        throw new Error(`"${line(q.question, 60)}" needs 2 to 8 options`);
      }
      return { question: line(q.question, 300), type: q.type, options };
    }),
  };
}

export function validate(args) {
  normalize(args);
}

// `answers` is one list of strings per question, or null if the form was skipped.
export async function handler(args, { askUser } = {}) {
  const form = normalize(args);
  if (!askUser) return 'No form is available here. Ask these questions in your reply instead.';
  const answers = await askUser(form);
  if (!answers) return 'The user skipped the form. Do not show it again; ask what they would like instead.';
  return form.questions
    .map((q, i) => {
      const given = [].concat(answers[i] ?? []).map((a) => line(a, 1000)).filter(Boolean);
      return `${i + 1}. ${q.question}\n   Answer: ${given.join('; ') || '(left blank)'}`;
    })
    .join('\n');
}
