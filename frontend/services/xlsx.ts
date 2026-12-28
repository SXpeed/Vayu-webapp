// Writes a table as an Excel file (.xlsx) for Ask AI's sheets: a frozen, filterable
// header, real dates and ₹ amounts, and totals that follow the filter. No library:
// an .xlsx is a zip of XML parts (views/inventoryXlsx.ts reads them the same way).

import { shownCell, totalsOf, type Cell, type SheetColumn, type SheetData } from '../sheetRules';

const utf8 = (s: string) => new TextEncoder().encode(s);

/** A number as little-endian bytes, the way zip headers store it. */
const le = (n: number, size: 2 | 4) => Uint8Array.from({ length: size }, (_, i) => (n >>> (8 * i)) & 255);

/** The parts as a zip. A gzip stream is a 10-byte header, the deflated bytes, then their CRC-32: all an entry needs. */
async function zip(files: Record<string, string>): Promise<Uint8Array<ArrayBuffer>[]> {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    const index: Uint8Array<ArrayBuffer>[] = [];
    let at = 0;
    for (const [path, xml] of Object.entries(files)) {
        const [name, raw] = [utf8(path), utf8(xml)];
        const gz = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
        const data = gz.subarray(10, -8);
        // Version 2.0, UTF-8 names, deflate, 1 January 1980, then CRC, sizes, name length, no extra field.
        const about = [le(20, 2), le(0x0800, 2), le(8, 2), le(0, 2), le(0x21, 2), gz.subarray(-8, -4), le(data.length, 4), le(raw.length, 4), le(name.length, 2), le(0, 2)];
        index.push(le(0x02014b50, 4), le(20, 2), ...about, le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(at, 4), name);
        const entry = [le(0x04034b50, 4), ...about, name, data];
        parts.push(...entry);
        at += sizeOf(entry);
    }
    const count = le(Object.keys(files).length, 2);
    return [...parts, ...index, le(0x06054b50, 4), le(0, 4), count, count, le(sizeOf(index), 4), le(at, 4), le(0, 2)];
}
const sizeOf = (chunks: Uint8Array[]) => chunks.reduce((n, c) => n + c.length, 0);

/** Text safe inside XML; Excel refuses a whole file over one control character, and a cell over 32,767. */
const xmlText = (s: string) => s.slice(0, 32_000).replaceAll(/[^\t\n\x20-\uFFFD]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Lakhs and crores whatever the computer's region: ₹1,20,000. (A format holds two conditions, so amounts below zero keep the western commas.) */
const rupees = (paise: string) => String.raw`[>=10000000]"₹"##\,##\,##\,##0${paise};[>=100000]"₹"##\,##\,##0${paise};"₹"##,##0${paise}`;
/** Where each look sits in the style list below; a total's is the same one 4 further on. */
const STYLE = { plain: 0, date: 1, money: 2, paise: 3, bold: 4, head: 8 };
const FORMATS = [0, 164, 165, 166];
/** Dates sit left, like the text beside them. */
const xf = (format: number, rest: string) => `<xf xfId="0" numFmtId="${format}" applyNumberFormat="1" applyAlignment="1" ${rest}><alignment horizontal="${format === 164 ? 'left' : 'general'}"/></xf>`;
const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="3">${
    ['dd mmm yyyy', rupees(''), rupees('.00')].map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xmlText(f).replaceAll('"', '&quot;')}"/>`).join('')
}</numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3EAD2"/></patternFill></fill></fills>'
    + '<borders count="2"><border/><border><left/><right/><top style="thin"/><bottom/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="9">${FORMATS.map(f => xf(f, 'fontId="0" fillId="0" borderId="0"')).join('')}${
        FORMATS.map(f => xf(f, 'fontId="1" fillId="0" borderId="1" applyFont="1" applyBorder="1"')).join('')}${
        xf(0, 'fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"')}</cellXfs></styleSheet>`;

/** 0 → A, 26 → AA. */
const letter = (i: number): string => (i > 25 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCodePoint(65 + (i % 26));

function cellXml(ref: string, v: Cell, style: number): string {
    const s = style ? ` s="${style}"` : '';
    if (v === null || v === '') return style ? `<c r="${ref}"${s}/>` : '';
    // Always text, never a formula, whatever a note or a name starts with.
    return typeof v === 'number' ? `<c r="${ref}"${s}><v>${v}</v></c>` : `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(v)}</t></is></c>`;
}

/** Excel counts days from 30 December 1899. Anything that isn't a day stays as it is: one NaN and Excel refuses the file. */
const serial = (day: string): Cell => { const n = Date.parse(day) / 86_400_000 + 25_569; return Number.isNaN(n) ? day : n; };
const styleOf = (c: SheetColumn, rows: Cell[][], i: number) => {
    if (c.type === 'date') return STYLE.date;
    if (c.type !== 'money') return STYLE.plain;
    return rows.some(r => Number(r[i]) % 1) ? STYLE.paise : STYLE.money;
};
/** Wide enough for what it shows (an amount may gain .00), up to 50 characters. */
const widthOf = (c: SheetColumn, rows: Cell[][], i: number, total: Cell) =>
    Math.min(50, Math.max(8, c.name.length + 4, ...[...rows.slice(0, 500).map(r => r[i]), total].map(v => shownCell(v, c.type).length + (c.type === 'money' ? 5 : 2))));

function sheetXml(data: SheetData): string {
    const { columns, rows } = data;
    const totals = totalsOf(data);
    const styles = columns.map((c, i) => styleOf(c, rows, i));
    const lastRow = rows.length + 1;
    const row = (n: number, cells: string[]) => `<row r="${n}">${cells.join('')}</row>`;
    const body = rows.map((r, n) => row(n + 2, columns.map((c, i) => cellXml(`${letter(i)}${n + 2}`, c.type === 'date' && r[i] ? serial(String(r[i])) : r[i], styles[i]))));
    if (rows.length && columns.some(c => c.total)) {
        body.push(row(lastRow + 1, columns.map((c, i) => {
            const at = `${letter(i)}${lastRow + 1}`;
            const style = styles[i] + STYLE.bold;
            if (!c.total) return cellXml(at, i ? null : 'Total', style);
            // 109 adds only the rows showing, so the total follows the filter.
            return `<c r="${at}" s="${style}"><f>SUBTOTAL(109,${letter(i)}2:${letter(i)}${lastRow})</f><v>${totals[c.name]}</v></c>`;
        })));
    }
    return '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
        + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
        + `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${widthOf(c, rows, i, totals[c.name] ?? null)}" customWidth="1"/>`).join('')}</cols>`
        + `<sheetData>${row(1, columns.map((c, i) => cellXml(`${letter(i)}1`, c.name, STYLE.head)))}${body.join('')}</sheetData>`
        + `<autoFilter ref="A1:${letter(columns.length - 1)}${lastRow}"/><pageSetup orientation="landscape" fitToHeight="0"/></worksheet>`;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (...list: [type: string, target: string][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
    list.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export async function writeXlsx(data: SheetData): Promise<Blob> {
    const parts = await zip({
        '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${
            [['workbook', 'sheet.main'], ['styles', 'styles'], ['worksheets/sheet1', 'worksheet']].map(([part, kind]) => `<Override PartName="/xl/${part}.xml" ContentType="${TYPE}.${kind}+xml"/>`).join('')}</Types>`,
        '_rels/.rels': HEAD + rels(['officeDocument', 'xl/workbook.xml']),
        'xl/workbook.xml': `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': HEAD + rels(['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']),
        'xl/styles.xml': HEAD + STYLES,
        'xl/worksheets/sheet1.xml': HEAD + sheetXml(data),
    });
    return new Blob(parts, { type: `${TYPE}.sheet` });
}
