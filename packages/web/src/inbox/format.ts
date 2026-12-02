/** Detail screens show ABSOLUTE dates (lists show relative — data rule 5). */
const pad2 = (n: number) => String(n).padStart(2, '0');

export function absoluteDate(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
}

export function absoluteDateFromIso(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}
