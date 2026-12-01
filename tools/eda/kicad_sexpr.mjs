// Keep quoted strings and numeric atoms distinct when embedding stock KiCad lands.
export const q = (value) => JSON.stringify(String(value));
export const value = (token) => token?.startsWith('"') ? JSON.parse(token) : token;
export const children = (node, key) => node.filter((entry) => Array.isArray(entry) && entry[0] === key);
export const child = (node, key) => children(node, key)[0];
export function parse(text) {
  const stack = [[]];
  for (const token of text.match(/"(?:\\.|[^"\\])*"|[()]|[^\s()"]+/g) ?? []) {
    if (token === '(') {
      const list = [];
      stack.at(-1).push(list);
      stack.push(list);
    } else if (token === ')') {
      if (stack.length < 2) throw new Error('Unexpected closing parenthesis');
      stack.pop();
    } else stack.at(-1).push(token);
  }
  if (stack.length !== 1 || stack[0].length !== 1) throw new Error('Unbalanced KiCad file');
  return stack[0][0];
}
export function print(node) {
  return Array.isArray(node) ? '(' + node.map(print).join(' ') + ')' : String(node);
}
