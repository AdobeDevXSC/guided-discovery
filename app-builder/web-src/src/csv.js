import { toCsv, fileText } from '../../actions/lib/csv';

export { toCsv };

export function download(filename, text) {
  const url = URL.createObjectURL(new Blob([fileText(text)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
