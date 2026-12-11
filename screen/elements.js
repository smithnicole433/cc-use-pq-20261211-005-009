export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text, click) {
  const node = el('button', text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

export async function get(path, options) {
  const response = await fetch(path, options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.message), value);
  return value;
}
