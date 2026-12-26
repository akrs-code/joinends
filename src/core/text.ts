/** Line endings and byte-order mark of an existing file, so edits can keep them. */
export interface TextStyle {
  bom: boolean;
  eol: '\n' | '\r\n';
}

export function normalizeText(raw: string): { text: string; style: TextStyle } {
  const bom = raw.startsWith('\uFEFF');
  const body = bom ? raw.slice(1) : raw;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lf = (body.match(/\n/g) ?? []).length - crlf;
  return { text: body.replace(/\r\n/g, '\n'), style: { bom, eol: crlf > lf ? '\r\n' : '\n' } };
}

export function restoreText(text: string, style: TextStyle): string {
  const body = style.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
  return (style.bom ? '\uFEFF' : '') + body;
}
