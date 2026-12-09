import { themeQuartz } from 'ag-grid-community';

export const stratumGridTheme = themeQuartz.withParams({
  backgroundColor: '#0b111b',
  foregroundColor: '#cbd5e1',
  headerBackgroundColor: '#090e17',
  headerTextColor: '#64748b',
  borderColor: 'rgba(148, 163, 184, 0.12)',
  columnBorder: false,
  rowBorder: { color: '#111a29', width: 1, style: 'solid' },
  rowHoverColor: '#101827',
  selectedRowBackgroundColor: '#152033',
  accentColor: '#38bdf8',
  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
  fontSize: 12,
  headerFontFamily: '"Inter", sans-serif',
  headerFontSize: 11,
  headerFontWeight: 500,
  rowHeight: 32,
  headerHeight: 34,
  cellHorizontalPadding: 10,
  wrapperBorder: false,
  wrapperBorderRadius: 0,
});

export const stratumCompactGridTheme = themeQuartz.withParams({
  backgroundColor: '#0b111b',
  foregroundColor: '#94a3b8',
  headerBackgroundColor: '#090e17',
  headerTextColor: '#64748b',
  borderColor: 'rgba(148, 163, 184, 0.12)',
  columnBorder: false,
  rowBorder: { color: '#111a29', width: 1, style: 'solid' },
  rowHoverColor: '#101827',
  selectedRowBackgroundColor: '#152033',
  accentColor: '#38bdf8',
  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
  fontSize: 11,
  headerFontFamily: '"Inter", sans-serif',
  headerFontSize: 10,
  headerFontWeight: 600,
  rowHeight: 28,
  headerHeight: 28,
  cellHorizontalPadding: 8,
  wrapperBorder: false,
  wrapperBorderRadius: 0,
});

// Preserved aliases for downstream consumers
export const zincGridTheme = stratumGridTheme;
export const zincCompactGridTheme = stratumCompactGridTheme;
