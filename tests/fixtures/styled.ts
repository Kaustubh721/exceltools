// A small formatted .xlsx, written by hand: SheetJS cannot write styles, and
// spelling the parts out shows exactly what the formatted exporter is given.
import { zipSync, strToU8 } from 'fflate';

export interface StyledOpts {
  fmt?: string; // number format of the date column
  accent?: string; // theme accent 1, used as the vendor fill
  reversed?: boolean; // columns in the opposite order
  table?: boolean;
  filtered?: boolean; // Beta rows hidden by an active filter
  gap?: boolean; // a blank row before the last one
  prefixed?: boolean; // <x:row> style element names
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';

export function styledXlsx(o: StyledOpts = {}): Uint8Array {
  const strings = ['Vendor', 'Date', 'Amount', 'Acme', 'Beta', 'Secret unused text'];
  const data: [number, number, number][] = [
    [3, 45658, 100],
    [4, 45659, 200],
    [3, 45660, 300],
    [4, 45661, 400],
  ];
  const cols = o.reversed ? ['C', 'B', 'A'] : ['A', 'B', 'C'];
  const row = (n: number, attrs: string, cells: string[]): string =>
    `<row r="${n}"${attrs}>${(o.reversed ? cells.reverse() : cells).join('')}</row>`;
  const body = [
    row(1, ' ht="30" customHeight="1"', [0, 1, 2].map((i) => `<c r="${cols[i]}1" s="1" t="s"><v>${i}</v></c>`)),
    ...data.map(([v, d, a], i) => {
      const n = i + 2 + (o.gap && i === 3 ? 1 : 0);
      return row(n, o.filtered && v === 4 ? ' hidden="1"' : '', [
        `<c r="${cols[0]}${n}" s="3" t="s"><v>${v}</v></c>`,
        `<c r="${cols[1]}${n}" s="2"><v>${d}</v></c>`,
        `<c r="${cols[2]}${n}"><f>50*${a / 50}</f><v>${a}</v></c>`,
      ]);
    }),
  ].join('');
  const filter = o.table
    ? ''
    : o.filtered
      ? '<autoFilter ref="A1:C5"><filterColumn colId="0"><filters><filter val="Acme"/></filters></filterColumn></autoFilter>'
      : '<autoFilter ref="A1:C5"/>';
  let sheet =
    `<worksheet xmlns="${NS}" xmlns:r="${R}"><sheetViews><sheetView tabSelected="1" workbookViewId="0">` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols><col min="1" max="1" width="22" customWidth="1"/></cols><sheetData>${body}</sheetData>${filter}` +
    `<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells>` +
    `<conditionalFormatting sqref="A2:C5"><cfRule type="expression" dxfId="0" priority="1"><formula>$C2&gt;150</formula></cfRule></conditionalFormatting>` +
    `${o.table ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : ''}</worksheet>`;
  let styles =
    `<styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="${o.fmt ?? 'dd-mmm-yyyy'}"/></numFmts>` +
    `<fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0"/></cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `<dxfs count="1"><dxf><font><color rgb="FFFF0000"/></font></dxf></dxfs></styleSheet>`;
  if (o.prefixed) {
    const prefix = (x: string): string => x.replace(/<(\/?)(\w)/g, '<$1x:$2').replace('xmlns=', 'xmlns:x=');
    sheet = prefix(sheet);
    styles = prefix(styles);
  }
  const colour = (n: string, v: string): string => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const theme =
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="C">` +
    colour('dk1', '000000') + colour('lt1', 'FFFFFF') + colour('dk2', '1F497D') + colour('lt2', 'EEECE1') +
    [o.accent ?? '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646'].map((c, i) => colour(`accent${i + 1}`, c)).join('') +
    colour('hlink', '0000FF') + colour('folHlink', '800080') + `</a:clrScheme></a:themeElements></a:theme>`;
  const rel = (id: string, type: string, target: string): string => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
  const rels = (x: string): string => `<Relationships xmlns="${PKG}/relationships">${x}</Relationships>`;
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const parts: Record<string, string> = {
    '[Content_Types].xml':
      `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${ct}.sharedStrings+xml"/></Types>`,
    '_rels/.rels': rels(rel('rId1', 'officeDocument', 'xl/workbook.xml')),
    'xl/workbook.xml': `<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels(
      rel('rId1', 'worksheet', 'worksheets/sheet1.xml') + rel('rId2', 'styles', 'styles.xml') + rel('rId3', 'sharedStrings', 'sharedStrings.xml') + rel('rId4', 'theme', 'theme/theme1.xml'),
    ),
    'xl/worksheets/sheet1.xml': sheet,
    'xl/styles.xml': styles,
    'xl/theme/theme1.xml': theme,
    'xl/sharedStrings.xml': `<sst xmlns="${NS}">${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`,
  };
  if (o.table) {
    parts['xl/worksheets/_rels/sheet1.xml.rels'] = rels(rel('rId1', 'table', '../tables/table1.xml'));
    parts['xl/tables/table1.xml'] =
      `<table xmlns="${NS}" id="1" name="tbl" displayName="tbl" ref="A1:C5"><autoFilter ref="A1:C5"/><tableColumns count="3">` +
      `<tableColumn id="1" name="Vendor"/><tableColumn id="2" name="Date"/><tableColumn id="3" name="Amount"/></tableColumns>` +
      `<tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>`;
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])));
}
