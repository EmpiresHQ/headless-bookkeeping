// Run in the runtime image: a valid PNG/PPM alone does not prove text survived.
// These standard PDF fonts are deliberately NOT embedded, just like supplier
// invoices. Poppler can exit successfully with a blank page if fonts are absent.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

function textPdf(font) {
  const content = 'BT /F1 20 Tf 15 100 Td (Invoice 123.45) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

for (const font of [
  'Times-Roman',
  'Times-Bold',
  'Helvetica',
  'Helvetica-Bold',
]) {
  const ppm = execFileSync('pdftoppm', ['-r', '72', '-singlefile', '-'], {
    input: textPdf(font),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const header = Buffer.from('P6\n200 200\n255\n');
  assert.ok(ppm.subarray(0, header.length).equals(header), 'Expected RGB PPM');
  const pixels = ppm.subarray(header.length);
  assert.equal(pixels.length, 200 * 200 * 3);
  let inkPixels = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    if (pixels[i] < 128) inkPixels++;
  }
  assert.ok(
    inkPixels > 100,
    `${font}: text vanished (${inkPixels} ink pixels)`,
  );
  console.log(`PASS ${font}: ${inkPixels} text pixels`);
}
