export class ReplyError extends Error {
  constructor(response, data) {
    super(data.message);
    this.code = data.code;
    this.status = response.status;
    this.details = data.details;
  }
}

export async function call(endpoint, options) {
  const response = await fetch('/api/' + endpoint, options);
  const content = await response.json();
  if (!response.ok) throw new ReplyError(response, content);
  return content;
}

export function operate(operation, key, input) {
  return call('actions/' + operation, {
    method: 'POST', headers: {'content-type': 'application/json', 'x-operation': key},
    body: JSON.stringify(input),
  });
}
