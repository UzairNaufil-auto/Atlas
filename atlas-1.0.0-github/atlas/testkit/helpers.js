// Scripted stand-in for the OpenAI client. Each entry in `script` is either
// an assistant message object or a function (messages) => message.
export function fakeClient(script) {
  let i = 0;
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        async create(params) {
          calls.push(structuredClone(params.messages));
          const step = script[Math.min(i++, script.length - 1)];
          const message = typeof step === 'function' ? step(params.messages) : step;
          if (message instanceof Error) throw message;
          return { choices: [{ message }] };
        },
      },
    },
  };
}

export function toolCall(id, name, args) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  };
}

export function finalText(text) {
  return { role: 'assistant', content: text };
}

export function fakeProvider(script) {
  const client = fakeClient(script);
  return { name: 'fake', model: 'fake-model', client };
}
