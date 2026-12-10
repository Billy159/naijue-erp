import type { SlipPrintConfig, SlipPrintDocument, SlipRenderedPage } from './slip-print.ts';
import { clampSlipConfig, formatSlipSubtotalLabel, resolveSlipTitle, SLIP_PRINTABLE_WIDTH_MM, slipBodyFontPt, slipColumnWidths, slipMetadata, slipVoidNotice } from './slip-print.ts';
export const LOCAL_PRINT_BRIDGE_URL = 'http://127.0.0.1:19877';
export const CURRENT_WIN_HELPER_VERSION = 11;
export const CURRENT_MAC_HELPER_VERSION = 9;
export interface LocalPrinterInfo { readonly name: string; readonly isDefault: boolean; }
export interface LocalPrintBridgeStatus {
  readonly connected: boolean;
  readonly outdated?: boolean;
  readonly platform?: string;
  readonly version?: number;
  readonly bartenderReady?: boolean;
  readonly canSelfUpdate?: boolean;
  readonly printers: readonly LocalPrinterInfo[];
}
export function isLocalPrintHelperOutdated(bridge: LocalPrintBridgeStatus): boolean {
  return bridge.connected && (bridge.platform === 'win32' ? (bridge.version ?? 0) < CURRENT_WIN_HELPER_VERSION : bridge.platform === 'darwin' ? (bridge.version ?? 0) < CURRENT_MAC_HELPER_VERSION : false);
}
export interface LabelBridgePrintItem {
  readonly sha256: string;
  readonly barcode: string | null;
  readonly sizeText: string;
  readonly colorText: string;
  readonly fitText: string;
  readonly quantity: number;
}
export interface LabelBridgePrintRequest {
  readonly jobKey?: string;
  readonly printerName: string;
  readonly labelKind: 'PRICE_TAG' | 'CARE_LABEL';
  readonly items: readonly LabelBridgePrintItem[];
}
export interface LabelBridgePreviewRequest {
  readonly sha256: string;
  readonly printerName?: string;
  readonly barcode: string | null;
  readonly sizeText: string;
  readonly colorText: string;
  readonly fitText: string;
}
export interface LabelBridgeOpenEditResult {
  readonly editId: string;
  readonly filePath: string;
  readonly initialSha256: string;
}
export interface LabelBridgePollEditResult {
  readonly changed: boolean;
  readonly sha256?: string;
  readonly byteSize?: number;
  readonly bytesBase64?: string;
  readonly fileName?: string;
}
export interface LocalPrintBridgePagePayload {
  readonly title: string; readonly voidNotice: string; readonly pageLabel: string; readonly isGoodsPage: boolean;
  readonly meta: readonly (readonly [string, string])[]; readonly columns: readonly string[];
  readonly alignments: readonly ('left' | 'center' | 'right')[]; readonly widthsRatio: readonly number[];
  readonly rows: readonly { readonly kind: 'group' | 'row' | 'total'; readonly cells: readonly string[] }[];
  readonly settlements: readonly { readonly seq: string; readonly method: string; readonly account: string; readonly amount: string }[];
  readonly amountSummary: readonly string[]; readonly transferSummary: readonly [string, string] | null;
  readonly address: string; readonly bodyFontPt: number;
}
export interface LocalPrintBridgeRequest {
  readonly printerName: string; readonly jobTitle: string; readonly paperWidthMm: number; readonly paperHeightMm: number;
  readonly offsetXMm: number; readonly offsetYMm: number; readonly pages: readonly LocalPrintBridgePagePayload[];
}
export function resolveLocalPrinterName(configuredName: string, bridge: LocalPrintBridgeStatus): string {
  if (!bridge.connected || bridge.printers.length === 0) return '';
  return configuredName && bridge.printers.some(p => p.name === configuredName) ? configuredName : (bridge.printers.find(p => p.isDefault) ?? bridge.printers[0]!).name;
}
export async function probeLocalPrintBridge(signal?: AbortSignal): Promise<LocalPrintBridgeStatus> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 700), combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/health`, { method: 'GET', mode: 'cors', headers: { 'X-Naijue-Print': '1' }, signal: combined });
    if (!response.ok) return { connected: false, printers: [] };
    const data = await response.json() as { ok?: boolean; service?: string; paperSize?: string; version?: unknown; platform?: string; bartenderReady?: unknown; canSelfUpdate?: unknown; printers?: unknown };
    if (!data?.ok || data.service !== 'naijue-print-helper' || !Array.isArray(data.printers)) return { connected: false, printers: [] };
    const ver = Number(data.version ?? 0);
    if (!(data.paperSize === '241x140mm' && ver >= 8)) return { connected: false, outdated: true, ...(typeof data.platform === 'string' ? { platform: data.platform } : {}), printers: [] };
    const printers: LocalPrinterInfo[] = [];
    for (const item of data.printers) {
      if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
        const name = ((item as { name: string }).name).trim();
        if (name) printers.push({ name, isDefault: Boolean((item as { isDefault?: unknown }).isDefault) });
      }
    }
    return {
      connected: true,
      ...(ver >= 9 ? { version: ver, bartenderReady: Boolean(data.bartenderReady) } : {}),
      ...(data.canSelfUpdate === true ? { canSelfUpdate: true } : {}),
      ...(typeof data.platform === 'string' ? { platform: data.platform } : {}),
      printers,
    };
  } catch { return { connected: false, printers: [] }; } finally { clearTimeout(timer); }
}
export function buildLocalPrintBridgeRequest(slip: SlipPrintDocument, pages: readonly SlipRenderedPage[], config: SlipPrintConfig, printerName: string): LocalPrintBridgeRequest {
  const cfg = clampSlipConfig(config), title = resolveSlipTitle(slip, cfg), voidNotice = slipVoidNotice(slip) ?? '', showPrice = (slip.kind === 'sales' && !cfg.hideSalesPrice) || (slip.kind === 'purchase' && !cfg.hidePurchasePrice);
  const widthsRatio = slipColumnWidths(showPrice).map(width => width / SLIP_PRINTABLE_WIDTH_MM);
  const meta = slipMetadata(slip);
  const alignments = widthsRatio.map(() => 'center' as const);
  const payloadPages: LocalPrintBridgePagePayload[] = pages.map(page => {
    const columns = page.isGoodsPage ? ['序', '存货名称', '款号', '颜色/版型', ...page.headerSizes, '数量', ...(showPrice ? ['单价', '金额'] : [])] : [];
    const rows: { kind: 'group' | 'row' | 'total'; cells: string[] }[] = [];
    if (page.isGoodsPage) {
      if (page.entries.length === 0) rows.push({ kind: 'row', cells: ['', '没有已记录明细', ...Array.from({ length: columns.length - 2 }, () => '')] });
      else for (const entry of page.entries) {
        rows.push(entry.kind === 'group'
          ? { kind: 'group', cells: ['', `尺码组切换：${entry.label}`, '', '', ...entry.sizes, '小计', ...(showPrice ? ['单价', '金额'] : [])] }
          : { kind: 'row', cells: [String(entry.seq), entry.row.productName, entry.row.productCode, entry.row.colorLabel, ...entry.row.quantities, entry.row.rowQuantity, ...(showPrice ? [entry.row.unitPrice ?? '', entry.row.rowAmount ?? ''] : [])] });
      }
      rows.push({ kind: 'total', cells: [...Array.from({ length: 3 + slip.slotCount }, () => ''), formatSlipSubtotalLabel(slip, page, showPrice), page.pageQuantity, ...(showPrice ? ['', page.pageAmountText ?? ''] : [])] });
    }
    return {
      title, voidNotice, pageLabel: `第 ${page.pageIndex + 1} / ${page.totalPages} 页`, isGoodsPage: page.isGoodsPage, meta, columns, alignments, widthsRatio, rows,
      settlements: page.settlements.map(s => ({ seq: String(s.seq), method: s.methodName, account: s.accountName, amount: s.amountText })),
      amountSummary: page.isLastPage && showPrice && slip.sales ? [`整单商品金额：${slip.sales.grossAmountText}`, `抹零优惠：${slip.sales.orderDiscountText}  应结金额：${slip.sales.netDueText}`] : [],
      transferSummary: page.isLastPage && slip.kind === 'transfer' && slip.transfer ? [slip.transfer.summaryText ? `商品汇总：${slip.transfer.summaryText}` : '', `整单调拨总数：${slip.totalQuantity} 件`]
        : page.isLastPage && slip.kind === 'purchase' && slip.purchase ? [`数量汇总：${slip.purchase.qtySummaryText}`, showPrice ? `应付净额：¥${slip.purchase.totalAmountText}` : ''] : null,
      address: slip.kind === 'sales' && cfg.showAddress ? cfg.addressText.trim() : '',
      bodyFontPt: slipBodyFontPt(slip, page),
    };
  });
  return { printerName, jobTitle: `${slip.number}-${title}`, paperWidthMm: 241, paperHeightMm: 140, offsetXMm: cfg.offsetXMm, offsetYMm: cfg.offsetYMm, pages: payloadPages };
}
export async function sendToLocalPrintBridge(payload: LocalPrintBridgeRequest, signal?: AbortSignal): Promise<void> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000), combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/print`, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json', 'X-Naijue-Print': '1' }, body: JSON.stringify(payload), signal: combined });
    if (!response.ok) { const text = await response.text().catch(() => ''); throw new Error(text || `本机打印小助手返回错误（${response.status}）`); }
  } finally { clearTimeout(timer); }
}
async function postLocalBridgeJson<T>(path: string, payload: unknown, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs), combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(`${LOCAL_PRINT_BRIDGE_URL}${path}`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'X-Naijue-Print': '1' },
      body: JSON.stringify(payload),
      signal: combined,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try { parsed = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { parsed = null; }
    if (!response.ok || !parsed || parsed.ok !== true) {
      const msg = typeof parsed?.error === 'string' && parsed.error.length > 0 ? parsed.error : (text || `本机打印小助手返回异常（HTTP ${response.status}）`);
      throw new Error(msg);
    }
    return parsed as T;
  } finally { clearTimeout(timer); }
}
export async function checkLabelBridgeCache(hashes: readonly string[], signal?: AbortSignal): Promise<readonly string[]> {
  if (hashes.length === 0) return [];
  const res = await postLocalBridgeJson<{ cached?: string[] }>('/label-cache-check', { hashes }, 5000, signal);
  return Array.isArray(res.cached) ? res.cached : [];
}
export async function checkLabelBridgeCompletedJobs(jobKeys: readonly string[], signal?: AbortSignal): Promise<{ readonly completed: readonly string[]; readonly uncertain: readonly string[] }> {
  if (jobKeys.length === 0) return { completed: [], uncertain: [] };
  const res = await postLocalBridgeJson<{ completed?: string[]; uncertain?: string[] }>('/label-job-check', { jobKeys }, 5000, signal);
  return { completed: Array.isArray(res.completed) ? res.completed : [], uncertain: Array.isArray(res.uncertain) ? res.uncertain : [] };
}
export async function putLabelBridgeCache(input: { readonly sha256: string; readonly fileName: string; readonly bytesBase64: string }, signal?: AbortSignal): Promise<void> {
  await postLocalBridgeJson<{ ok: boolean }>('/label-cache-put', input, 15_000, signal);
}
export async function printLabelsViaBridge(req: LabelBridgePrintRequest, signal?: AbortSignal): Promise<{ readonly printedCount: number }> {
  const res = await postLocalBridgeJson<{ printedCount?: unknown }>('/print-labels', req, 120_000, signal);
  const cnt = Number(res.printedCount);
  if (!Number.isSafeInteger(cnt) || cnt < 1) throw new Error('本机打印小助手未返回有效打印张数，请重试确认');
  return { printedCount: cnt };
}
export async function previewLabelViaBridge(req: LabelBridgePreviewRequest, signal?: AbortSignal): Promise<{ readonly pngDataUrl: string }> {
  const res = await postLocalBridgeJson<{ pngBase64?: string }>('/preview-label', req, 30_000, signal);
  if (!res.pngBase64) throw new Error('BarTender 未能生成预览图');
  return { pngDataUrl: `data:image/png;base64,${res.pngBase64}` };
}
export async function openLabelInBarTender(req: { readonly sha256: string; readonly fileName: string }, signal?: AbortSignal): Promise<LabelBridgeOpenEditResult> {
  return postLocalBridgeJson<LabelBridgeOpenEditResult>('/open-label', req, 15_000, signal);
}
export async function pollLabelBarTenderEdit(editId: string, signal?: AbortSignal): Promise<LabelBridgePollEditResult> {
  return postLocalBridgeJson<LabelBridgePollEditResult>('/poll-label-edit', { editId }, 10_000, signal);
}
export async function openLocalPrinterPreferences(printerName: string, signal?: AbortSignal): Promise<void> {
  const name = printerName.trim();
  if (!name) throw new Error('请先选择要设置的打印机');
  await postLocalBridgeJson<{ ok: boolean }>('/printer-preferences', { printerName: name }, 10_000, signal);
}
const WINDOWS_PS1 = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing
$listener=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,19877); $listener.Start()
if($PSScriptRoot){[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'helper.pid'),[string]$PID,[System.Text.Encoding]::ASCII)}
$script:AllowedOrigins=[System.Collections.Generic.HashSet[string]]::new([string[]]@(__NAIJUE_ALLOWED_ORIGINS_PS__),[System.StringComparer]::Ordinal)
if($PSScriptRoot){$af=Join-Path $PSScriptRoot 'allowed-origins.txt';if(Test-Path -LiteralPath $af){foreach($ln in (Get-Content -LiteralPath $af -ErrorAction SilentlyContinue)){$t=$ln.Trim();if($t -match '^https://[A-Za-z0-9.\\-\\[\\]:]+$'){[void]$script:AllowedOrigins.Add($t)}}}}
if($env:NAIJUE_PRINT_ALLOWED_ORIGINS){foreach($part in ($env:NAIJUE_PRINT_ALLOWED_ORIGINS -split ',')){$t=$part.Trim();if($t -match '^https://[A-Za-z0-9.\\-\\[\\]:]+$'){[void]$script:AllowedOrigins.Add($t)}}}
function Test-AllowedOrigin($o){if(-not $o){return $false};return ($script:AllowedOrigins.Contains($o) -or $o -match '^http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d{1,5})?$')}
function Write-Http($stream,$code,$reason,$origin,$bodyObj){
  $bodyBytes=if($null -ne $bodyObj){[System.Text.Encoding]::UTF8.GetBytes(($bodyObj|ConvertTo-Json -Depth 12 -Compress))}else{[byte[]]@()}
  $cors=if(Test-AllowedOrigin $origin){"Access-Control-Allow-Origin: $origin\`r\`nAccess-Control-Allow-Methods: GET, POST, OPTIONS\`r\`nAccess-Control-Allow-Headers: Content-Type, X-Naijue-Print\`r\`nAccess-Control-Allow-Private-Network: true\`r\`nVary: Origin\`r\`n"}else{''}
  $hdr="HTTP/1.1 $code $reason\`r\`n$($cors)Content-Type: application/json; charset=utf-8\`r\`nContent-Length: $($bodyBytes.Length)\`r\`nConnection: close\`r\`n\`r\`n"
  $hdrBytes=[System.Text.Encoding]::ASCII.GetBytes($hdr); $stream.Write($hdrBytes,0,$hdrBytes.Length)
  if($bodyBytes.Length -gt 0){$stream.Write($bodyBytes,0,$bodyBytes.Length)}; $stream.Flush()
}
function Read-HttpRequest($stream){
  $ms=[System.IO.MemoryStream]::new(); $buf=New-Object byte[] 4096; $hdrEnd=-1
  while($hdrEnd -lt 0){
    $n=$stream.Read($buf,0,$buf.Length); if($n -le 0){return $null}; $ms.Write($buf,0,$n); $all=$ms.ToArray()
    for($i=0;$i -le $all.Length-4;$i++){if($all[$i] -eq 13 -and $all[$i+1] -eq 10 -and $all[$i+2] -eq 13 -and $all[$i+3] -eq 10){$hdrEnd=$i+4;break}}
    if($all.Length -gt 65536){throw 'Header too large'}
  }
  $all=$ms.ToArray(); $hdrText=[System.Text.Encoding]::ASCII.GetString($all,0,$hdrEnd); $lines=$hdrText -split "\`r\`n"; $parts=$lines[0] -split ' '
  $headers=@{}; for($i=1;$i -lt $lines.Count;$i++){$ln=$lines[$i]; $idx=$ln.IndexOf(':'); if($idx -gt 0){$headers[$ln.Substring(0,$idx).Trim().ToLower()]=$ln.Substring($idx+1).Trim()}}
  $cl=if($headers.ContainsKey('content-length')){[int]$headers['content-length']}else{0}; if($cl -gt 12582912){throw 'Body too large'}; $bodyMs=[System.IO.MemoryStream]::new()
  if($all.Length -gt $hdrEnd){$bodyMs.Write($all,$hdrEnd,$all.Length-$hdrEnd)}
  while($bodyMs.Length -lt $cl){$n=$stream.Read($buf,0,$buf.Length); if($n -le 0){break}; $bodyMs.Write($buf,0,$n)}
  return @{method=$parts[0];path=$parts[1].Split('?')[0];headers=$headers;body=[System.Text.Encoding]::UTF8.GetString($bodyMs.ToArray())}
}
function Print-SlipJob($job){
  $doc=[System.Drawing.Printing.PrintDocument]::new(); if($job.printerName){$doc.PrinterSettings.PrinterName=[string]$job.printerName}; $doc.DocumentName=[string]$job.jobTitle
  $ps=[System.Drawing.Printing.PaperSize]::new('Naijue241x140',949,551); $mg=[System.Drawing.Printing.Margins]::new(0,0,0,0)
  $doc.DefaultPageSettings.PaperSize=$ps; $doc.DefaultPageSettings.Margins=$mg; $doc.DefaultPageSettings.Landscape=$false
  $doc.add_QueryPageSettings({ param($s,$e); $e.PageSettings.PaperSize=$ps; $e.PageSettings.Margins=$mg; $e.PageSettings.Landscape=$false })
  $pages=@($job.pages); $script:idx=0; $mmToUnit=100.0/25.4
  $doc.add_PrintPage({
    param($s,$e); $p=$pages[$script:idx]; $g=$e.Graphics; $g.ResetTransform(); $g.PageUnit=[System.Drawing.GraphicsUnit]::Display
    $hmx=[math]::Min(100.0,[math]::Max(0.0,[double]$e.PageSettings.HardMarginX)); $hmy=[math]::Max(0.0,[double]$e.PageSettings.HardMarginY); $g.TranslateTransform(-$hmx,-$hmy)
    $ox=(17.0+[double]$job.offsetXMm)*$mmToUnit; $oy=[math]::Max(($hmy+2.0*$mmToUnit),((11.5+[double]$job.offsetYMm)*$mmToUnit)); $w=180.0*$mmToUnit; $maxY=(134.5+[double]$job.offsetYMm)*$mmToUnit
    $pen=[System.Drawing.Pen]::new([System.Drawing.Color]::Black,0.5); $brush=[System.Drawing.Brushes]::Black
    $fTitle=[System.Drawing.Font]::new('SimSun',14,[System.Drawing.FontStyle]::Bold); $fMeta=[System.Drawing.Font]::new('SimSun',9,[System.Drawing.FontStyle]::Regular)
    $fHead=[System.Drawing.Font]::new('SimSun',[float]$p.bodyFontPt,[System.Drawing.FontStyle]::Bold); $fSmall=[System.Drawing.Font]::new('SimSun',8.5,[System.Drawing.FontStyle]::Regular)
    $fCell=[System.Drawing.Font]::new('SimSun',[float]$p.bodyFontPt,[System.Drawing.FontStyle]::Regular)
    function Measure-WrapH($txt,$font,$cw,$minH){if(!$txt){return $minH};$sz=$g.MeasureString($txt,$font,[System.Drawing.SizeF]::new($cw,10000),$sfLW);return [math]::Max($minH,($sz.Height+1))}
    $sfC=[System.Drawing.StringFormat]::new(); $sfC.Alignment='Center'; $sfC.LineAlignment='Center'; $sfC.Trimming='EllipsisCharacter'; $sfC.FormatFlags='NoWrap'
    $sfL=[System.Drawing.StringFormat]::new(); $sfL.Alignment='Near'; $sfL.LineAlignment='Center'; $sfL.Trimming='EllipsisCharacter'; $sfL.FormatFlags='NoWrap'
    $sfR=[System.Drawing.StringFormat]::new(); $sfR.Alignment='Far'; $sfR.LineAlignment='Center'; $sfR.Trimming='EllipsisCharacter'; $sfR.FormatFlags='NoWrap'
    $sfLW=[System.Drawing.StringFormat]::new([System.Drawing.StringFormat]::GenericTypographic); $sfLW.Alignment='Near'; $sfLW.LineAlignment='Center'
    $sfCW=[System.Drawing.StringFormat]::new([System.Drawing.StringFormat]::GenericTypographic); $sfCW.Alignment='Center'; $sfCW.LineAlignment='Center'
    $sfRW=[System.Drawing.StringFormat]::new([System.Drawing.StringFormat]::GenericTypographic); $sfRW.Alignment='Far'; $sfRW.LineAlignment='Center'
    $g.DrawString([string]$p.title,$fTitle,$brush,[System.Drawing.RectangleF]::new($ox,$oy,$w,24),$sfC); $g.DrawString([string]$p.pageLabel,$fSmall,$brush,[System.Drawing.RectangleF]::new($ox,$oy+4,$w,14),$sfR); $y=$oy+24
    if([string]$p.voidNotice){$g.DrawRectangle($pen,$ox,$y,$w,14); $g.DrawString([string]$p.voidNotice,$fSmall,$brush,[System.Drawing.RectangleF]::new($ox,$y,$w,14),$sfC); $y+=15}
    $meta=@($p.meta); for($m=0;$m -lt $meta.Count;$m++){$col=$m%3; $row=[math]::Floor($m/3); $mx=$ox+$col*($w/3); $g.DrawString(($meta[$m][0]+'：'+$meta[$m][1]),$fMeta,$brush,[System.Drawing.RectangleF]::new($mx,$y+$row*14,$w/3,14),$sfL)}
    $y+=30; $ratios=@($p.widthsRatio); $cols=@($p.columns); $baseRowH=$(if([float]$p.bodyFontPt -le 8.5){4.0}else{4.5})*$mmToUnit
    if($cols.Count -gt 0){$g.DrawLine($pen,$ox,$y,$ox+$w,$y)
      $priced=$cols[$cols.Count-1] -eq '金额'; $sizeEnd=$cols.Count-$(if($priced){3}else{1}); $headH=6.6*$mmToUnit; $fSizeHead=[System.Drawing.Font]::new('SimSun',$(if($priced){7.5}else{8}),[System.Drawing.FontStyle]::Bold)
      for($c=4;$c -lt $cols.Count;$c++){$txt=[string]$cols[$c]; $hf=if($c -lt $sizeEnd){$fSizeHead}else{$fHead}; if($txt.Length -gt 3){$headH=[math]::Max($headH,(Measure-WrapH $txt $hf (($w*[double]$ratios[$c])-1.5) $headH))}}
      $cx=$ox; for($c=0;$c -lt $cols.Count;$c++){$cw=$w*[double]$ratios[$c]; $hf=if($c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$fHead}; $g.DrawString([string]$cols[$c],$hf,$brush,[System.Drawing.RectangleF]::new($cx+0.75,$y,$cw-1.5,$headH),$sfCW); $cx+=$cw; $g.DrawLine($pen,$cx,$y,$cx,$y+$headH)}
      $g.DrawLine($pen,$ox,$y,$ox,$y+$headH); $g.DrawLine($pen,$ox,$y+$headH,$ox+$w,$y+$headH); $y+=$headH
      foreach($r in @($p.rows)){
        $cells=@($r.cells); $font=if($r.kind -eq 'row'){$fCell}else{$fHead}; $rowH=if($r.kind -eq 'group'){$headH}else{$baseRowH}; $isTot=($r.kind -eq 'total'); $isGrp=($r.kind -eq 'group'); $spanCols=if($isTot){$sizeEnd}elseif($isGrp){[math]::Min(4,$cols.Count)}else{0}
        for($c=1;$c -lt $cols.Count;$c++){if(($isTot -or $isGrp) -and $c -lt $spanCols){continue}; $txt=[string]$cells[$c]; $cf=if($isGrp -and $c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$font}; if($txt){$rowH=[math]::Max($rowH,(Measure-WrapH $txt $cf (($w*[double]$ratios[$c])-1.5) $rowH))}}
        $cx=$ox
        if($spanCols -gt 0){
          $spanW=0.0; for($c=0;$c -lt $spanCols;$c++){$spanW+=$w*[double]$ratios[$c]}; $spanTxt=if($isGrp){[string]$cells[1]}else{[string]$cells[$spanCols-1]}
          if($spanTxt.Length -gt 6){$rowH=[math]::Max($rowH,(Measure-WrapH $spanTxt $font ([math]::Max(10.0,$spanW-4)) $rowH))}
          $spanSf=if($isGrp){$sfLW}else{$sfRW}; $g.DrawString($spanTxt,$font,$brush,[System.Drawing.RectangleF]::new($cx+2,$y,$spanW-4,$rowH),$spanSf); $cx+=$spanW; $g.DrawLine($pen,$cx,$y,$cx,$y+$rowH)
        }
        for($c=$spanCols;$c -lt $cols.Count;$c++){$cw=$w*[double]$ratios[$c]; $al=$p.alignments[$c]; $cf=if($isGrp -and $c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$font}; $sf=if($al -eq 'left'){$sfLW}elseif($al -eq 'right'){$sfRW}else{$sfCW}; $g.DrawString([string]$cells[$c],$cf,$brush,[System.Drawing.RectangleF]::new($cx+0.75,$y,$cw-1.5,$rowH),$sf); $cx+=$cw; $g.DrawLine($pen,$cx,$y,$cx,$y+$rowH)}
        $g.DrawLine($pen,$ox,$y,$ox,$y+$rowH); $g.DrawLine($pen,$ox,$y+$rowH,$ox+$w,$y+$rowH); $y+=$rowH
      }
    }
    if(@($p.settlements).Count -gt 0){
      $sy=$y+4; if($cols.Count -eq 0){$g.DrawString('收退款明细（续页）',$fHead,$brush,[System.Drawing.RectangleF]::new($ox,$sy,$w,12),$sfL); $sy+=13}
      $sw=$w*0.58; $scw=@(($sw*0.10),($sw*0.24),($sw*0.40),($sw*0.26)); $sh=@('序号','结算方式','账号名称','收款金额')
      $g.DrawLine($pen,$ox,$sy,$ox+$sw,$sy); $cx=$ox
      for($c=0;$c -lt 4;$c++){$g.DrawString($sh[$c],$fHead,$brush,[System.Drawing.RectangleF]::new($cx,$sy,$scw[$c],$baseRowH),$sfC); $cx+=$scw[$c]; $g.DrawLine($pen,$cx,$sy,$cx,$sy+$baseRowH)}
      $g.DrawLine($pen,$ox,$sy,$ox,$sy+$baseRowH); $g.DrawLine($pen,$ox,$sy+$baseRowH,$ox+$sw,$sy+$baseRowH); $sy+=$baseRowH
      foreach($st in @($p.settlements)){
        $sv=@([string]$st.seq,[string]$st.method,[string]$st.account,[string]$st.amount); $srH=$baseRowH
        for($c=1;$c -lt 4;$c++){if($sv[$c].Length -gt 4){$srH=[math]::Max($srH,(Measure-WrapH $sv[$c] $fCell ([math]::Max(10.0,$scw[$c]-4)) $srH))}}
        $cx=$ox; for($c=0;$c -lt 4;$c++){$g.DrawString($sv[$c],$fCell,$brush,[System.Drawing.RectangleF]::new($cx+2,$sy,$scw[$c]-4,$srH),$sfCW); $cx+=$scw[$c]; $g.DrawLine($pen,$cx,$sy,$cx,$sy+$srH)}
        $g.DrawLine($pen,$ox,$sy,$ox,$sy+$srH); $g.DrawLine($pen,$ox,$sy+$srH,$ox+$sw,$sy+$srH); $sy+=$srH
      }
    }
    $ay=$y+5; foreach($line in @($p.amountSummary)){$aw=$w*0.40; $ah=Measure-WrapH ([string]$line) $fSmall $aw 14; $g.DrawString([string]$line,$fSmall,$brush,[System.Drawing.RectangleF]::new($ox+$w*0.60,$ay,$aw,$ah),$sfRW); $ay+=$ah}
    if($p.transferSummary){$g.DrawString([string]$p.transferSummary[0],$fSmall,$brush,[System.Drawing.RectangleF]::new($ox,$y+4,$w*0.7,14),$sfL); $g.DrawString([string]$p.transferSummary[1],$fSmall,$brush,[System.Drawing.RectangleF]::new($ox+$w*0.7,$y+4,$w*0.3,14),$sfR)}
    if($p.address){$g.DrawString([string]$p.address,$fSmall,$brush,[System.Drawing.RectangleF]::new($ox,$maxY-14,$w,14),$sfL)}
    $script:idx++; $e.HasMorePages=($script:idx -lt $pages.Count)
  })
  $doc.Print(); $doc.Dispose()
}
$script:BaseDir=if($PSScriptRoot){$PSScriptRoot}else{Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'NaijuePrintHelper'}
$script:BtwCacheDir=Join-Path $script:BaseDir 'btw-cache'
$script:BtwTempDir=Join-Path $script:BaseDir 'btw-temp'
$script:BtwEditDir=Join-Path $script:BaseDir 'btw-editing'
New-Item -ItemType Directory -Force -Path $script:BtwCacheDir,$script:BtwTempDir,$script:BtwEditDir|Out-Null
$script:EditSessions=@{}
$script:JobLogFile=Join-Path $script:BaseDir 'completed-label-jobs.log'
$script:CompletedPrintJobs=@{}; $script:PendingPrintJobs=@{}; $script:JobLogLoaded=$false
function Ensure-JobLogLoaded{ if($script:JobLogLoaded){ return }; if(Test-Path -LiteralPath $script:JobLogFile){ foreach($ln in [System.IO.File]::ReadAllLines($script:JobLogFile,[System.Text.Encoding]::UTF8)){ $parts=$ln.Split([char]9); if($parts.Length -eq 3 -and $parts[0] -and $parts[2] -eq 'OK'){ try{ $k=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[0])); if($parts[1] -eq 'PENDING'){ $script:PendingPrintJobs[$k]=$true }elseif($parts[1] -eq 'FAILED'){ $script:PendingPrintJobs.Remove($k) }elseif($parts[1] -match '^[1-9][0-9]*$'){ $script:CompletedPrintJobs[$k]=[int]$parts[1]; $script:PendingPrintJobs.Remove($k) } }catch{} } } }; $script:JobLogLoaded=$true }
try{ Ensure-JobLogLoaded }catch{}
function Write-JobLog($jobKey,[string]$state){ $b64=[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($jobKey)); [System.IO.File]::AppendAllText($script:JobLogFile,([char]10+$b64+[char]9+$state+[char]9+'OK'+[char]10),[System.Text.Encoding]::UTF8) }
$script:BtEngine=$null
$script:BtSdkLoaded=$false
try{ $asm=[System.Reflection.Assembly]::LoadWithPartialName('Seagull.BarTender.Print'); if($null -ne $asm){ $script:BtSdkLoaded=$true } }catch{}
function Get-BtEngine{
  if(-not $script:BtSdkLoaded){ throw 'BarTender 10.1 SDK 未就绪，请确认本机已安装 BarTender 10.1 且使用 32 位打印小助手' }
  if($null -eq $script:BtEngine){
    $eng=New-Object Seagull.BarTender.Print.Engine
    $eng.Start()
    $script:BtEngine=$eng
  }
  return $script:BtEngine
}
function Stop-BtEngine{
  if($null -ne $script:BtEngine){ try{ $script:BtEngine.Stop([Seagull.BarTender.Print.SaveOptions]::DoNotSaveChanges) }catch{}; $script:BtEngine=$null }
}
function Get-FileSha256Hex([byte[]]$bytes){
  $sha=[System.Security.Cryptography.SHA256]::Create()
  try{ return ([BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()) }finally{ $sha.Dispose() }
}
function Test-ValidSha256([string]$h){ return ($h -match '^[a-f0-9]{64}$') }
function Get-BtwCachePath([string]$sha){
  if(-not (Test-ValidSha256 $sha)){ throw '无效的模板校验码' }
  return (Join-Path $script:BtwCacheDir ($sha+'.btw'))
}
function Patch-BtwTempCopy([string]$srcPath,[string]$barcode,[string]$sizeText,[string]$colorText,[string]$fitText){
  $raw=[System.IO.File]::ReadAllBytes($srcPath)
  $outPath=Join-Path $script:BtwTempDir (([Guid]::NewGuid().ToString('N'))+'.btw')
  $marker=[byte[]]@(0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82,0x00,0x01)
  $zpos=-1
  for($i=$raw.Length-$marker.Length;$i -ge 0;$i--){
    $ok=$true; for($j=0;$j -lt $marker.Length;$j++){ if($raw[$i+$j] -ne $marker[$j]){ $ok=$false; break } }
    if($ok){ $zpos=$i+$marker.Length; break }
  }
  if($zpos -lt 0){ for($i=$raw.Length-2;$i -ge 0;$i--){ if($raw[$i] -eq 0x78 -and $raw[$i+1] -eq 0x9c){ $zpos=$i; break } } }
  if($zpos -lt 0 -or $zpos+2 -ge $raw.Length -or $raw[$zpos] -ne 0x78 -or $raw[$zpos+1] -ne 0x9c){
    [System.IO.File]::Copy($srcPath,$outPath,$true); return @{path=$outPath;barcodePatched=$false}
  }
  try{
    $inMs=[System.IO.MemoryStream]::new($raw,$zpos+2,$raw.Length-$zpos-2)
    $ds=[System.IO.Compression.DeflateStream]::new($inMs,[System.IO.Compression.CompressionMode]::Decompress)
    $decMs=[System.IO.MemoryStream]::new(); $ds.CopyTo($decMs); $ds.Dispose(); $inMs.Dispose()
    $dec=$decMs.ToArray(); $decMs.Dispose(); $allowBinaryBc=$false
    if($barcode){
      $pHasNamed=$false; $pInBc=$false; $pObjHit=$false; $pObjCnt=0; $pi=0; $pn=$dec.Length
      while($pi -lt $pn){
        if($pi+4 -le $pn -and $dec[$pi] -eq 0xff -and $dec[$pi+1] -eq 0xfe -and $dec[$pi+2] -eq 0xff){
          $plb=$dec[$pi+3]; $pcl=if($plb -lt 0xff){$plb}elseif($pi+6 -le $pn){[BitConverter]::ToUInt16($dec,$pi+4)}else{0}; $phl=if($plb -lt 0xff){4}else{6}; $pst=$pi+$phl; $pen=$pst+($pcl*2)
          if($pcl -gt 0 -and $pen -le $pn){ $ps=[System.Text.Encoding]::Unicode.GetString($dec,$pst,$pcl*2).Trim(); if($ps -ieq 'barcode' -or $ps -eq '条码'){ $pHasNamed=$true; break }; if($ps -match '^(?:条形码|Bar Code)\\s*\\d*$'){ $pInBc=$true; $pObjHit=$false }elseif($ps -match '^(?:文本|Text|方框|Box|线条|Line|图片|Picture|背景|Background|层|Layer|格式|Format)\\s*\\d*$'){ $pInBc=$false }elseif($pInBc -and (-not $pObjHit) -and ($ps -match '^\\d{8,18}$')){ $pObjHit=$true; $pObjCnt++ }; $pi=$pen; continue }
        }
        $pi++
      }
      if((-not $pHasNamed) -and ($pObjCnt -eq 1)){ $allowBinaryBc=$true }
    }
    $outMs=[System.IO.MemoryStream]::new()
    $i=0; $n=$dec.Length; $patched=$false; $inBcObj=$false; $bcPatched=$false
    while($i -lt $n){
      if($i+4 -le $n -and $dec[$i] -eq 0xff -and $dec[$i+1] -eq 0xfe -and $dec[$i+2] -eq 0xff){
        $lb=$dec[$i+3]; $charLen=0; $hdrLen=4
        if($lb -lt 0xff){ $charLen=$lb } elseif($i+6 -le $n){ $charLen=[BitConverter]::ToUInt16($dec,$i+4); $hdrLen=6 }
        $st=$i+$hdrLen; $en=$st+($charLen*2)
        if($charLen -gt 0 -and $en -le $n){
          $s=[System.Text.Encoding]::Unicode.GetString($dec,$st,$charLen*2); $ns=$s; $stTrim=$s.Trim()
          if($allowBinaryBc){
            if($stTrim -match '^(?:条形码|Bar Code)\\s*\\d*$'){ $inBcObj=$true }
            elseif($stTrim -match '^(?:文本|Text|方框|Box|线条|Line|图片|Picture|背景|Background|层|Layer|格式|Format)\\s*\\d*$'){ $inBcObj=$false }
            elseif($inBcObj -and ($stTrim -match '^\\d{8,18}$')){ $ns=$barcode; $bcPatched=$true }
          }
          if($sizeText){
            if($ns -match '\\b\\d{3}/\\d{2,3}[A-Za-z]\\b'){ $ns=[regex]::Replace($ns,'\\b\\d{3}/\\d{2,3}[A-Za-z](?:\\s*(?:\\([^)]*\\)|（[^）]*）))?',{ param($m) $sizeText }) }
            elseif($ns -match '^(?:号型|尺码|规格)[:：]'){ $ns=[regex]::Replace($ns,'^((?:号型|尺码|规格)[:：]\\s*).*$',{ param($m) $m.Groups[1].Value+$sizeText }) }
          }
          if($colorText -and $ns -match '^(?:颜色)[:：]'){ $ns=[regex]::Replace($ns,'^(颜色[:：]\\s*).*$',{ param($m) $m.Groups[1].Value+$colorText }) }
          if($fitText -and $ns -match '^(?:版型)[:：]'){ $ns=[regex]::Replace($ns,'^(版型[:：]\\s*).*$',{ param($m) $m.Groups[1].Value+$fitText }) }
          if($ns -cne $s){
            $patched=$true; $nb=[System.Text.Encoding]::Unicode.GetBytes($ns); $nl=$ns.Length
            if($nl -lt 255){ $outMs.Write([byte[]]@(0xff,0xfe,0xff,[byte]$nl),0,4) }
            else{ $lb2=[BitConverter]::GetBytes([uint16]$nl); $outMs.Write([byte[]]@(0xff,0xfe,0xff,0xff,$lb2[0],$lb2[1]),0,6) }
            $outMs.Write($nb,0,$nb.Length); $i=$en; continue
          }
          $outMs.Write($dec,$i,$en-$i); $i=$en; continue
        }
      }
      $outMs.WriteByte($dec[$i]); $i++
    }
    if(-not $patched){ $outMs.Dispose(); [System.IO.File]::Copy($srcPath,$outPath,$true); return @{path=$outPath;barcodePatched=$bcPatched} }
    $newDec=$outMs.ToArray(); $outMs.Dispose()
    $compMs=[System.IO.MemoryStream]::new()
    $compMs.Write([byte[]]@(0x78,0x9c),0,2)
    $df=[System.IO.Compression.DeflateStream]::new($compMs,[System.IO.Compression.CompressionMode]::Compress,$true)
    $df.Write($newDec,0,$newDec.Length); $df.Dispose()
    $s1=[uint32]1; $s2=[uint32]0
    foreach($b in $newDec){ $s1=($s1+$b)%65521; $s2=($s2+$s1)%65521 }
    $adler=($s2 -shl 16) -bor $s1
    $compMs.Write([byte[]]@([byte](($adler -shr 24) -band 0xff),[byte](($adler -shr 16) -band 0xff),[byte](($adler -shr 8) -band 0xff),[byte]($adler -band 0xff)),0,4)
    $compBytes=$compMs.ToArray(); $compMs.Dispose()
    $finalMs=[System.IO.MemoryStream]::new()
    $finalMs.Write($raw,0,$zpos); $finalMs.Write($compBytes,0,$compBytes.Length)
    [System.IO.File]::WriteAllBytes($outPath,$finalMs.ToArray()); $finalMs.Dispose()
    return @{path=$outPath;barcodePatched=$bcPatched}
  }catch{
    [System.IO.File]::Copy($srcPath,$outPath,$true); return @{path=$outPath;barcodePatched=$false}
  }
}
function Set-BtNamedSubStrings($doc,[string]$barcode,[string]$sizeText,[string]$colorText,[string]$fitText){
  $bcSet=$false
  foreach($sub in $doc.SubStrings){
    $nm=[string]$sub.Name
    if($barcode -and ($nm -ieq 'barcode' -or $nm -eq '条码')){ $sub.Value=$barcode; $bcSet=$true }
    elseif($sizeText -and ($nm -ieq 'size_text' -or $nm -ieq 'model_text' -or $nm -eq '号型' -or $nm -eq '规格' -or $nm -eq '尺码')){ $sub.Value=$sizeText }
    elseif($colorText -and ($nm -ieq 'color' -or $nm -eq '颜色')){ $sub.Value=$colorText }
    elseif($fitText -and ($nm -ieq 'fit' -or $nm -eq '版型')){ $sub.Value=$fitText }
  }
  return $bcSet
}
function Invoke-BtPrintBatch($job){
  Ensure-JobLogLoaded
  $jobKey=[string]$job.jobKey
  if($jobKey -and $script:CompletedPrintJobs.ContainsKey($jobKey)){ return [int]$script:CompletedPrintJobs[$jobKey] }
  if($jobKey -and $script:PendingPrintJobs.ContainsKey($jobKey)){ throw '上次打印中途小助手异常退出或写盘失败，无法确认打印机是否已出纸，已阻止自动重打，请核对已出纸张后重新发起' }
  $eng=Get-BtEngine; $printer=[string]$job.printerName; $printed=0; $walWritten=$false
  foreach($item in @($job.items)){
    $src=Get-BtwCachePath ([string]$item.sha256)
    if(-not (Test-Path -LiteralPath $src)){ throw ('本机缓存缺少模板: '+[string]$item.sha256) }
    $bc=[string]$item.barcode
    $patch=Patch-BtwTempCopy $src $bc ([string]$item.sizeText) ([string]$item.colorText) ([string]$item.fitText)
    $tmp=$patch.path
    $doc=$null
    try{
      $doc=if($printer){ $eng.Documents.Open($tmp,$printer) }else{ $eng.Documents.Open($tmp) }
      $namedBc=Set-BtNamedSubStrings $doc $bc ([string]$item.sizeText) ([string]$item.colorText) ([string]$item.fitText)
      if($bc -and (-not $namedBc) -and (-not $patch.barcodePatched)){ throw '该价格牌模板未检测到可替换的条码对象（请点击「在 BarTender 中打开」，把条码对象命名为 barcode 后保存同步）' }
      $qty=[Math]::Max(1,[int]$item.quantity)
      try{ $doc.PrintSetup.UseDatabase=$false }catch{}; try{ $doc.PrintSetup.SelectRecordsAtPrint=$false }catch{}; try{ $doc.PrintSetup.PrintToFile=$false }catch{}; try{ $doc.PrintSetup.EnablePrompting=$false }catch{}; try{ $doc.PrintSetup.AutoPrintAgain=$false }catch{}
      if($doc.PrintSetup.SupportsSerializedLabels){ try{ $doc.PrintSetup.NumberOfSerializedLabels=1 }catch{ throw '该模板的序列化标签数无法锁定为 1，请点击「在 BarTender 中打开」关闭序列化后保存同步' } } else { $serErr=$false; try{ if([int]$doc.PrintSetup.NumberOfSerializedLabels -ne 1){ $serErr=$true } }catch{ foreach($sub in $doc.SubStrings){ try{ if($sub.SerializeBy -and [string]$sub.SerializeBy -ne 'None'){ $serErr=$true; break } }catch{} } }; if($serErr){ throw '该模板启用了序列化张数且由数据源控制，请点击「在 BarTender 中打开」关闭序列化后保存同步' } }
      if(-not $doc.PrintSetup.SupportsIdenticalCopies){ throw '该模板的「相同标签份数」设为由数据源控制，无法按 ERP 指定张数打印；请点击「在 BarTender 中打开」，在打印设置里将份数改为手动输入后保存同步' }
      try{ $doc.PrintSetup.IdenticalCopiesOfLabel=$qty }catch{ throw '该模板不支持设置打印份数，请点击「在 BarTender 中打开」，在打印设置里将份数改为手动输入后保存同步' }
      if($jobKey -and (-not $walWritten)){ Write-JobLog $jobKey 'PENDING'; $script:PendingPrintJobs[$jobKey]=$true; $walWritten=$true }
      $res=$doc.Print('NaijueLabelJob',30000)
      if($res -ne [Seagull.BarTender.Print.Result]::Success){ if($walWritten -and $printed -eq 0 -and $res -eq [Seagull.BarTender.Print.Result]::Failure){ try{ Write-JobLog $jobKey 'FAILED'; $script:PendingPrintJobs.Remove($jobKey) }catch{} }; throw ('BarTender 打印失败或超时: '+[string]$res) }
      $printed+=$qty
    }finally{
      if($null -ne $doc){ try{ $doc.Close([Seagull.BarTender.Print.SaveOptions]::DoNotSaveChanges) }catch{} }
      Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
  }
  if($jobKey){ $script:CompletedPrintJobs[$jobKey]=$printed; $script:PendingPrintJobs.Remove($jobKey); try{ Write-JobLog $jobKey ([string]$printed) }catch{} }
  return $printed
}
function Invoke-BtPreview($req){
  $eng=Get-BtEngine
  $src=Get-BtwCachePath ([string]$req.sha256)
  if(-not (Test-Path -LiteralPath $src)){ throw '本机缓存缺少模板' }
  $bc=[string]$req.barcode
  $patch=Patch-BtwTempCopy $src $bc ([string]$req.sizeText) ([string]$req.colorText) ([string]$req.fitText)
  $tmp=$patch.path
  $prevDir=Join-Path $script:BtwTempDir ([Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $prevDir | Out-Null
  $doc=$null
  try{
    $printer=[string]$req.printerName
    $doc=if($printer){ $eng.Documents.Open($tmp,$printer) }else{ $eng.Documents.Open($tmp) }
    $namedBc=Set-BtNamedSubStrings $doc $bc ([string]$req.sizeText) ([string]$req.colorText) ([string]$req.fitText)
    if($bc -and (-not $namedBc) -and (-not $patch.barcodePatched)){ throw '该价格牌模板未检测到可替换的条码对象（请点击「在 BarTender 中打开」，把条码对象命名为 barcode 后保存同步）' }
    try{ $doc.PrintSetup.UseDatabase=$false }catch{}; try{ $doc.PrintSetup.SelectRecordsAtPrint=$false }catch{}; try{ $doc.PrintSetup.PrintToFile=$false }catch{}; try{ $doc.PrintSetup.EnablePrompting=$false }catch{}; try{ $doc.PrintSetup.AutoPrintAgain=$false }catch{}; try{ $doc.PrintSetup.NumberOfSerializedLabels=1 }catch{}
    if($doc.PrintSetup.SupportsIdenticalCopies){ try{ $doc.PrintSetup.IdenticalCopiesOfLabel=1 }catch{} }
    try{ $doc.ExportPrintPreviewToFile($prevDir,'preview_%PageNumber%.png',[Seagull.BarTender.Print.ImageType]::PNG,[Seagull.BarTender.Print.ColorDepth]::ColorDepth24bit,[Seagull.BarTender.Print.Resolution]::new(200),[System.Drawing.Color]::White,[Seagull.BarTender.Print.OverwriteOptions]::Overwrite,$true,$true,[ref]$null) | Out-Null }catch{}
    $pngFile=Get-ChildItem -LiteralPath $prevDir -Filter '*.png' | Sort-Object Name | Select-Object -First 1
    if(-not $pngFile){
      $fallbackPng=Join-Path $prevDir 'preview_1.png'
      $doc.ExportImageToFile($fallbackPng,[Seagull.BarTender.Print.ImageType]::PNG,[Seagull.BarTender.Print.ColorDepth]::ColorDepth24bit,[Seagull.BarTender.Print.Resolution]::new(200),[Seagull.BarTender.Print.OverwriteOptions]::Overwrite) | Out-Null
      $pngFile=Get-ChildItem -LiteralPath $prevDir -Filter '*.png' | Sort-Object Name | Select-Object -First 1
    }
    if(-not $pngFile){ throw 'BarTender 未生成打印预览图' }
    $bytes=[System.IO.File]::ReadAllBytes($pngFile.FullName)
    return [Convert]::ToBase64String($bytes)
  }finally{
    if($null -ne $doc){ try{ $doc.Close([Seagull.BarTender.Print.SaveOptions]::DoNotSaveChanges) }catch{} }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $prevDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
while($true){
  $client=$listener.AcceptTcpClient(); $origin=$null; $stream=$null
  try{
    $client.ReceiveTimeout=15000; $client.SendTimeout=15000; $stream=$client.GetStream(); $req=Read-HttpRequest $stream; if($null -eq $req){continue}; $origin=$req.headers['origin']
    if($req.method -eq 'OPTIONS'){if(-not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; Write-Http $stream 204 'No Content' $origin $null; continue}
    if($req.method -eq 'GET' -and $req.path -eq '/health'){if($origin -and -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $def=[System.Drawing.Printing.PrinterSettings]::new().PrinterName; $list=@(); foreach($n in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters){$list+=@{name=[string]$n;isDefault=([string]$n -eq $def)}}; Write-Http $stream 200 'OK' $origin @{ok=$true;service='naijue-print-helper';version=11;canSelfUpdate=$true;paperSize='241x140mm';platform='win32';bartenderReady=$script:BtSdkLoaded;pid=$PID;printers=$list}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/self-update'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $rawBytes=[Convert]::FromBase64String([string]$p.scriptBase64); if($rawBytes.Length -lt 256 -or $rawBytes.Length -gt 524288){ throw '升级脚本大小异常' }; if((Get-FileSha256Hex $rawBytes) -ne ([string]$p.sha256).ToLowerInvariant()){ throw '升级脚本校验和不匹配' }; $txt=[System.Text.Encoding]::UTF8.GetString($rawBytes); if(-not $txt.Contains('naijue-print-helper')){ throw '升级脚本标识无效' }; try{ [System.IO.File]::WriteAllLines((Join-Path $script:BaseDir 'allowed-origins.txt'),[string[]]$script:AllowedOrigins,[System.Text.Encoding]::ASCII) }catch{}; $dst=Join-Path $script:BaseDir 'print-helper.ps1'; $tmp=$dst+'.'+([Guid]::NewGuid().ToString('N'))+'.tmp'; try{ [System.IO.File]::WriteAllBytes($tmp,$rawBytes); [System.IO.File]::Copy($tmp,$dst,$true); Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }catch{ Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; throw }; Write-Http $stream 200 'OK' $origin @{ok=$true;restarting=$true}; $client.Close(); Stop-BtEngine; $listener.Stop(); $vbs=Join-Path ([Environment]::GetFolderPath('Startup')) 'NaijuePrintHelper.vbs'; if(Test-Path -LiteralPath $vbs){ Start-Process -WindowStyle Hidden -FilePath wscript.exe -ArgumentList ('"'+($vbs -replace '"','\\"')+'"') }else{ $psExe=Join-Path $env:WINDIR 'SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe'; if(-not (Test-Path -LiteralPath $psExe)){ $psExe='powershell' }; Start-Process -WindowStyle Hidden -FilePath $psExe -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+($dst -replace '"','\\"')+'"') }; exit 0}
    if($req.method -eq 'POST' -and $req.path -eq '/shutdown'){if($req.headers['x-naijue-print'] -ne '1' -or ($origin -and -not (Test-AllowedOrigin $origin))){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; Stop-BtEngine; Write-Http $stream 200 'OK' $origin @{ok=$true}; $client.Close(); $listener.Stop(); exit 0}
    if($req.method -eq 'POST' -and $req.path -eq '/print'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $job=$req.body|ConvertFrom-Json; Print-SlipJob $job; Write-Http $stream 200 'OK' $origin @{ok=$true}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/label-cache-check'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $cached=@(); foreach($h in @($p.hashes)){ if(Test-ValidSha256 ([string]$h)){ $fp=Join-Path $script:BtwCacheDir (([string]$h)+'.btw'); if(Test-Path -LiteralPath $fp){ try{ if((Get-FileSha256Hex ([System.IO.File]::ReadAllBytes($fp))) -eq [string]$h){ $cached+=[string]$h } else { Remove-Item -LiteralPath $fp -Force -ErrorAction SilentlyContinue } }catch{ Remove-Item -LiteralPath $fp -Force -ErrorAction SilentlyContinue } } } }; Write-Http $stream 200 'OK' $origin @{ok=$true;cached=$cached}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/label-cache-put'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $fp=Get-BtwCachePath ([string]$p.sha256); $bytes=[Convert]::FromBase64String([string]$p.bytesBase64); if((Get-FileSha256Hex $bytes) -ne [string]$p.sha256){ throw '模板校验和不匹配' }; $tmpFp=$fp+'.'+([Guid]::NewGuid().ToString('N'))+'.tmp'; try{ [System.IO.File]::WriteAllBytes($tmpFp,$bytes); if(Test-Path -LiteralPath $fp){ Remove-Item -LiteralPath $fp -Force -ErrorAction SilentlyContinue }; [System.IO.File]::Move($tmpFp,$fp) }catch{ Remove-Item -LiteralPath $tmpFp -Force -ErrorAction SilentlyContinue; throw }; Write-Http $stream 200 'OK' $origin @{ok=$true}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/print-labels'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $job=$req.body|ConvertFrom-Json; $cnt=Invoke-BtPrintBatch $job; Write-Http $stream 200 'OK' $origin @{ok=$true;printedCount=$cnt}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/label-job-check'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; Ensure-JobLogLoaded; $p=$req.body|ConvertFrom-Json; $done=@(); $unc=@(); foreach($k in @($p.jobKeys)){ $ks=[string]$k; if($ks -and $script:CompletedPrintJobs.ContainsKey($ks)){ $done+=$ks }elseif($ks -and $script:PendingPrintJobs.ContainsKey($ks)){ $unc+=$ks } }; Write-Http $stream 200 'OK' $origin @{ok=$true;completed=$done;uncertain=$unc}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/preview-label'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $b64=Invoke-BtPreview $p; Write-Http $stream 200 'OK' $origin @{ok=$true;pngBase64=$b64}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/open-label'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $src=Get-BtwCachePath ([string]$p.sha256); if(-not (Test-Path -LiteralPath $src)){ throw '本机缓存缺少模板' }; $editId=[Guid]::NewGuid().ToString('N'); $dir=Join-Path $script:BtwEditDir $editId; New-Item -ItemType Directory -Force -Path $dir|Out-Null; $safeName=([System.IO.Path]::GetFileName([string]$p.fileName)); if(-not $safeName){ $safeName='template.btw' }; $dst=Join-Path $dir $safeName; [System.IO.File]::Copy($src,$dst,$true); $script:EditSessions[$editId]=@{path=$dst;fileName=$safeName;initialSha256=[string]$p.sha256}; Start-Process -FilePath $dst; Write-Http $stream 200 'OK' $origin @{ok=$true;editId=$editId;filePath=$dst;initialSha256=[string]$p.sha256}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/poll-label-edit'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $eid=[string]$p.editId; if(-not $script:EditSessions.ContainsKey($eid)){ Write-Http $stream 200 'OK' $origin @{ok=$true;changed=$false}; continue }; $sess=$script:EditSessions[$eid]; if(-not (Test-Path -LiteralPath $sess.path)){ Write-Http $stream 200 'OK' $origin @{ok=$true;changed=$false}; continue }; $bytes=[System.IO.File]::ReadAllBytes($sess.path); $curSha=Get-FileSha256Hex $bytes; if($curSha -eq $sess.initialSha256){ Write-Http $stream 200 'OK' $origin @{ok=$true;changed=$false}; continue }; Write-Http $stream 200 'OK' $origin @{ok=$true;changed=$true;sha256=$curSha;byteSize=$bytes.Length;bytesBase64=[Convert]::ToBase64String($bytes);fileName=$sess.fileName}; continue}
    if($req.method -eq 'POST' -and $req.path -eq '/printer-preferences'){if($req.headers['x-naijue-print'] -ne '1' -or -not (Test-AllowedOrigin $origin)){Write-Http $stream 403 'Forbidden' $null @{ok=$false;error='FORBIDDEN'}; continue}; $p=$req.body|ConvertFrom-Json; $want=[string]$p.printerName; $matched=$null; foreach($n in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters){if([string]$n -ceq $want){$matched=[string]$n; break}}; if(-not $matched){ throw '未找到指定的本机打印机' }; $sysnative=Join-Path $env:WINDIR 'Sysnative\\rundll32.exe'; $rundll=if(Test-Path -LiteralPath $sysnative){ $sysnative }else{ Join-Path $env:WINDIR 'System32\\rundll32.exe' }; $quotedPrinter='"' + ($matched -replace '"','\\"') + '"'; Start-Process -FilePath $rundll -WindowStyle Normal -ArgumentList ('printui.dll,PrintUIEntry /e /n ' + $quotedPrinter); Write-Http $stream 200 'OK' $origin @{ok=$true}; continue}
    Write-Http $stream 404 'Not Found' $origin @{ok=$false;error='NOT_FOUND'}
  }catch{if($null -ne $stream){try{Write-Http $stream 500 'Internal Server Error' $origin @{ok=$false;error=$_.Exception.Message}}catch{}}}
  finally{$client.Close()}
}`;
const MAC_PERL = `use strict; use warnings; use utf8; use IO::Select; use IO::Socket::INET; use JSON::PP qw(decode_json encode_json); use Encode qw(decode_utf8 encode_utf8); use File::Temp qw(tempfile); use MIME::Base64 qw(decode_base64); use Digest::SHA qw(sha256_hex);
$SIG{PIPE} = 'IGNORE'; my $stopping = 0; $SIG{TERM} = $SIG{INT} = sub { $stopping = 1; };
my $PORT = 19877; my $BASE = ($ENV{HOME} || '') . '/Library/Application Support/NaijuePrintHelper'; my $JXA = "$BASE/render_pdf.js";
sub list_printers {
  my $def = ''; if (open(my $dfh, '-|', '/usr/bin/lpstat', '-d')) { while (my $ln = <$dfh>) { $ln = decode_utf8($ln); if ($ln =~ /[:：]\\s*(\\S+)\\s*$/) { $def = $1; last; } } close $dfh; }
  my @printers; if (open(my $efh, '-|', '/usr/bin/lpstat', '-e')) { while (my $ln = <$efh>) { $ln = decode_utf8($ln); $ln =~ s/^\\s+|\\s+$//g; next unless length $ln; push @printers, { name => $ln, isDefault => ($ln eq $def ? JSON::PP::true : JSON::PP::false) }; } close $efh; }
  return \\@printers;
}
my %ALLOWED_ORIGINS = map { $_ => 1 } (__NAIJUE_ALLOWED_ORIGINS_PL__);
if (open(my $afh, '<', "$BASE/allowed-origins.txt")) { while (my $ln = <$afh>) { $ln =~ s/^\\s+|\\s+$//g; $ALLOWED_ORIGINS{$ln} = 1 if $ln =~ /^https:\\/\\/[A-Za-z0-9.\\-\\[\\]:]+$/; } close $afh; }
if (defined $ENV{NAIJUE_PRINT_ALLOWED_ORIGINS}) { for my $part (split /,/, $ENV{NAIJUE_PRINT_ALLOWED_ORIGINS}) { $part =~ s/^\\s+|\\s+$//g; $ALLOWED_ORIGINS{$part} = 1 if $part =~ /^https:\\/\\/[A-Za-z0-9.\\-\\[\\]:]+$/; } }
sub allowed_origin {
  my ($o) = @_; return 0 unless defined $o && length $o;
  return $ALLOWED_ORIGINS{$o} || $o =~ /^http:\\/\\/(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d{1,5})?$/;
}
sub write_http {
  my ($c, $code, $reason, $origin, $obj) = @_; my $body = defined $obj ? encode_json($obj) : '';
  my $cors = allowed_origin($origin) ? "Access-Control-Allow-Origin: $origin\\r\\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\\r\\nAccess-Control-Allow-Headers: Content-Type, X-Naijue-Print\\r\\nAccess-Control-Allow-Private-Network: true\\r\\nVary: Origin\\r\\n" : '';
  print $c "HTTP/1.1 $code $reason\\r\\n" . $cors . "Content-Type: application/json; charset=utf-8\\r\\nContent-Length: " . length($body) . "\\r\\nConnection: close\\r\\n\\r\\n" . $body;
}
sub read_req {
  my ($c) = @_; my ($raw, $hdr_end) = ('', -1);
  while ($hdr_end < 0) { my $buf = ''; my $n = sysread($c, $buf, 4096); return undef if !defined($n) || $n == 0; $raw .= $buf; $hdr_end = index($raw, "\\r\\n\\r\\n"); die 'Header too large' if length($raw) > 65536; }
  my ($hdr_text, $body) = (substr($raw, 0, $hdr_end), substr($raw, $hdr_end + 4)); my @lines = split(/\\r\\n/, $hdr_text); my ($method, $target) = split(/ /, $lines[0] || ''); return undef unless defined $method && defined $target;
  my ($path) = split(/\\?/, $target, 2); my %hdrs; for my $i (1 .. $#lines) { $hdrs{lc($1)} = $2 if $lines[$i] =~ /^([^:]+):\\s*(.*)$/; }
  my $cl = int($hdrs{'content-length'} || 0); die 'Body too large' if $cl > 5 * 1024 * 1024;
  while (length($body) < $cl) { my $buf = ''; my $n = sysread($c, $buf, 4096); last if !defined($n) || $n == 0; $body .= $buf; }
  $body = substr($body, 0, $cl) if length($body) > $cl; return { method => $method, path => $path, headers => \\%hdrs, body => $body };
}
my $server = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $PORT, Proto => 'tcp', Listen => 16, ReuseAddr => 1) or die "Cannot bind 127.0.0.1:$PORT: $!";
if (open(my $pfh, '>', "$BASE/helper.pid")) { print $pfh "$$"; close $pfh; }
my $sel = IO::Select->new($server);
while (!$stopping) {
  next unless $sel->can_read(0.3); my $client = $server->accept() or next; binmode($client); my $origin = '';
  eval {
    local $SIG{ALRM} = sub { die 'Request timeout' }; alarm(15); my $req = read_req($client); alarm(0); return unless $req;
    $origin = defined $req->{headers}{origin} ? $req->{headers}{origin} : '';
    if ($req->{method} eq 'OPTIONS') { if (!allowed_origin($origin)) { write_http($client, 403, 'Forbidden', '', { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; } write_http($client, 204, 'No Content', $origin, undef); return; }
    if ($req->{method} eq 'GET' && $req->{path} eq '/health') { if (length($origin) && !allowed_origin($origin)) { write_http($client, 403, 'Forbidden', '', { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; } write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true, service => 'naijue-print-helper', version => 9, canSelfUpdate => JSON::PP::true, paperSize => '241x140mm', platform => 'darwin', pid => 0 + $$, printers => list_printers() }); return; }
    if ($req->{method} eq 'POST' && $req->{path} eq '/self-update') { if (($req->{headers}{'x-naijue-print'} || '') ne '1' || !allowed_origin($origin)) { write_http($client, 403, 'Forbidden', '', { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; } my $p = decode_json($req->{body}); my $pl = decode_base64($p->{scriptBase64} || ''); die 'Invalid script size' if length($pl) < 256 || length($pl) > 524288; die 'SHA256 mismatch' if lc($p->{sha256} || '') ne sha256_hex($pl); die 'Invalid script marker' if index($pl, 'naijue-print-helper') < 0; my $jxa; if (defined $p->{jxaBase64} && length($p->{jxaBase64})) { $jxa = decode_base64($p->{jxaBase64}); die 'JXA SHA256 mismatch' if lc($p->{jxaSha256} || '') ne sha256_hex($jxa); } my $tmp = "$BASE/server.pl.tmp.$$"; my $jtmp = "$BASE/render_pdf.js.tmp.$$"; eval { open(my $sfh, '>', $tmp) or die "Write failed: $!"; binmode($sfh); print $sfh $pl; close($sfh) or die "Close failed: $!"; if (defined $jxa) { open(my $jfh, '>', $jtmp) or die "Write jxa failed: $!"; binmode($jfh); print $jfh $jxa; close($jfh) or die "Close jxa failed: $!"; } if (open(my $afh, '>', "$BASE/allowed-origins.txt")) { print $afh "$_\\n" for sort keys %ALLOWED_ORIGINS; close $afh; } if (defined $jxa) { rename($jtmp, $JXA) or die "Rename jxa failed: $!"; } rename($tmp, "$BASE/server.pl") or die "Rename failed: $!"; }; if ($@) { unlink $tmp, $jtmp; die $@; } write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true, restarting => JSON::PP::true }); close $client; close $server; exec('/usr/bin/perl', "$BASE/server.pl") or exit 1; }
    if ($req->{method} eq 'POST' && $req->{path} eq '/shutdown') { if (($req->{headers}{'x-naijue-print'} || '') ne '1' || (length($origin) && !allowed_origin($origin))) { write_http($client, 403, 'Forbidden', '', { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; } write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true }); $stopping = 1; return; }
    if ($req->{method} eq 'POST' && $req->{path} eq '/print') {
      if (($req->{headers}{'x-naijue-print'} || '') ne '1' || !allowed_origin($origin)) { write_http($client, 403, 'Forbidden', '', { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; }
      my $job = decode_json($req->{body}); my ($jfh, $json_path) = tempfile('naijue_slip_XXXXXX', SUFFIX => '.json', DIR => '/tmp', UNLINK => 0);
      binmode($jfh); print $jfh $req->{body}; close $jfh; my $pdf_path = "$json_path.pdf";
      eval {
        my $rc = system('/usr/bin/osascript', '-l', 'JavaScript', $JXA, $json_path, $pdf_path); die "render_pdf failed ($rc)" if $rc != 0;
        my @cmd = ('/usr/bin/lp', '-o', 'media=Custom.241x140mm', '-o', 'fit-to-page=false');
        push @cmd, ('-d', encode_utf8("$job->{printerName}")) if defined $job->{printerName} && length "$job->{printerName}";
        push @cmd, $pdf_path; my $lprc = system(@cmd); die "lp failed ($lprc)" if $lprc != 0;
      };
      my $err = $@; unlink $json_path, $pdf_path; die $err if $err; write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true }); return;
    }
    write_http($client, 404, 'Not Found', $origin, { ok => JSON::PP::false, error => 'NOT_FOUND' });
  };
  alarm(0); if ($@) { my $msg = "$@"; $msg =~ s/\\s+$//; eval { write_http($client, 500, 'Internal Server Error', $origin, { ok => JSON::PP::false, error => $msg }); }; } close $client;
}
close $server; exit 0;
`;
const MAC_JXA = `ObjC.import("Foundation"); ObjC.import("AppKit"); ObjC.import("PDFKit");
function run(argv) {
  var args = Array.isArray(argv) && argv[0] === "--" ? argv.slice(1) : (argv || []); if (args.length < 2) throw new Error("Usage: render_pdf.js <job.json> <out.pdf>");
  var raw = $.NSString.stringWithContentsOfFileEncodingError(args[0], $.NSUTF8StringEncoding, null); if (!raw || raw.isNil()) throw new Error("Cannot read job json");
  var job = JSON.parse(ObjC.unwrap(raw)), pages = Array.isArray(job.pages) ? job.pages : [], offsetX = Number(job.offsetXMm || 0), offsetY = Number(job.offsetYMm || 0), ptPerMm = 72.0 / 25.4;
  var pageW = 683.15, pageH = 396.85, scale = 3, pw = Math.round(pageW * scale), ph = Math.round(pageH * scale);
  function cocoaRect(x, y, rw, rh) { return $.NSMakeRect(x, pageH - y - rh, Math.max(0, rw), Math.max(0, rh)); }
  function makeAttrs(size, bold, align, wrap) {
    var style = $.NSMutableParagraphStyle.alloc.init; style.setAlignment(align === "left" ? $.NSTextAlignmentLeft : $.NSTextTab.alloc.initWithTypeLocation(align === "right" ? $.NSRightTabStopType : $.NSCenterTabStopType, 0).alignment); // AppKit resolves the native alignment enum for this architecture.
    style.setLineBreakMode(wrap ? $.NSLineBreakByCharWrapping : $.NSLineBreakByTruncatingTail); if (wrap) style.setMaximumLineHeight(size * 1.1);
    var font = $.NSFont.fontWithNameSize(bold ? "STSongti-SC-Bold" : "STSongti-SC-Regular", size) || (bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size));
    var attrs = $.NSMutableDictionary.alloc.init; attrs.setObjectForKey(font, $.NSFontAttributeName); attrs.setObjectForKey($.NSColor.blackColor, $.NSForegroundColorAttributeName); attrs.setObjectForKey(style, $.NSParagraphStyleAttributeName); return attrs;
  }
  function measureH(text, width, size, bold, minH) {
    var s = String(text || ""); if (!s) return minH || 0;
    var a = makeAttrs(size, bold, "left", true), opts = $.NSStringDrawingUsesLineFragmentOrigin | $.NSStringDrawingUsesFontLeading, ns = $.NSString.stringWithString(s);
    var box = ns.boundingRectWithSizeOptionsAttributes($.NSMakeSize(width, pageH), opts, a);
    return Math.max(minH, Math.ceil(box.size.height) + 0.8);
  }
  function drawLine(x1, y1, x2, y2) { $.NSBezierPath.strokeLineFromPointToPoint($.NSMakePoint(x1, pageH - y1), $.NSMakePoint(x2, pageH - y2)); }
  function drawTxt(text, x, y, rw, rh, size, bold, align, wrap) {
    var s = String(text || ""); if (!s) return;
    var attrs = makeAttrs(size, bold, align, !!wrap), ns = $.NSString.stringWithString(s), opts = wrap ? ($.NSStringDrawingUsesLineFragmentOrigin | $.NSStringDrawingUsesFontLeading) : $.NSStringDrawingUsesFontLeading;
    var box = ns.boundingRectWithSizeOptionsAttributes($.NSMakeSize(Math.max(4, rw), wrap ? Math.max(rh, 300) : rh + 6), opts, attrs), th = Math.ceil(box.size.height), ty = y + (rh - th) / 2;
    var rect = cocoaRect(x, ty, rw, th);
    if (wrap) ns.drawWithRectOptionsAttributesContext(rect, opts, attrs, $.NSStringDrawingContext.alloc.init);
    else ns.drawInRectWithAttributes(rect, attrs);
  }
  var doc = $.PDFDocument.alloc.init; $.NSBezierPath.setDefaultLineWidth(0.5);
  for (var pi = 0; pi < pages.length; pi++) {
    var p = pages[pi] || {}, rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, pw, ph, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
    rep.setSize($.NSMakeSize(pageW, pageH)); var gctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    $.NSGraphicsContext.saveGraphicsState; $.NSGraphicsContext.setCurrentContext(gctx); $.NSColor.whiteColor.setFill; $.NSBezierPath.fillRect($.NSMakeRect(0, 0, pageW, pageH)); $.NSColor.blackColor.setStroke;
    var ox = (17.0 + offsetX) * ptPerMm, oy = (11.5 + offsetY) * ptPerMm, w = 180.0 * ptPerMm, maxY = (134.5 + offsetY) * ptPerMm;
    drawTxt(p.title || "", ox, oy, w, 18, 14, true, "center", false); drawTxt(p.pageLabel || "", ox, oy + 2, w, 11, 8.5, false, "right", false); var y = oy + 19;
    if (p.voidNotice) { var box = $.NSBezierPath.bezierPathWithRect(cocoaRect(ox, y, w, 12)); box.setLineWidth(0.5); box.stroke; drawTxt(p.voidNotice, ox + 2, y + 0.5, w - 4, 11, 8.5, true, "center", false); y += 13; }
    var meta = Array.isArray(p.meta) ? p.meta : [];
    for (var mi = 0; mi < meta.length; mi++) { var pair = meta[mi]; if (!pair || pair.length < 2) continue; var col = mi % 3, row = Math.floor(mi / 3); drawTxt(String(pair[0]) + "：" + String(pair[1]), ox + col * (w / 3), y + row * 11, w / 3, 11, 9, false, "left", false); }
    y += 23; var cols = Array.isArray(p.columns) ? p.columns : [], ratios = Array.isArray(p.widthsRatio) ? p.widthsRatio : [], aligns = Array.isArray(p.alignments) ? p.alignments : [], bodyFont = p.bodyFontPt, baseRowH = (bodyFont <= 8.5 ? 4.0 : 4.5) * ptPerMm;
    if (cols.length > 0) { drawLine(ox, y, ox + w, y);
      var priced = cols[cols.length - 1] === "金额", sizeEnd = cols.length - (priced ? 3 : 1), sizeFont = priced ? 7.5 : 8, headH = 6.6 * ptPerMm;
      for (var ci = 4; ci < cols.length; ci++) { var htxt = String(cols[ci] || ""); if (htxt.length > 3) headH = Math.max(headH, measureH(htxt, w * Number(ratios[ci] || 0) - 1.5, ci < sizeEnd ? sizeFont : bodyFont, true, headH)); }
      var cx = ox; for (var ci2 = 0; ci2 < cols.length; ci2++) { var cw2 = w * Number(ratios[ci2] || 0); drawTxt(cols[ci2], cx + 0.75, y + 0.1, cw2 - 1.5, headH - 0.2, (ci2 >= 4 && ci2 < sizeEnd) ? sizeFont : bodyFont, true, "center", true); cx += cw2; drawLine(cx, y, cx, y + headH); }
      drawLine(ox, y, ox, y + headH); drawLine(ox, y + headH, ox + w, y + headH); y += headH; var rows = Array.isArray(p.rows) ? p.rows : [];
      for (var ri = 0; ri < rows.length; ri++) {
        var r = rows[ri] || {}, kind = String(r.kind || "row"), cells = Array.isArray(r.cells) ? r.cells : [], isTot = kind === "total", isGrp = kind === "group", spanCols = isTot ? sizeEnd : (isGrp ? Math.min(4, cols.length) : 0), rowH = isGrp ? headH : baseRowH;
        for (var ci3 = Math.max(1, spanCols); ci3 < cols.length; ci3++) { var ctxt = String(cells[ci3] || ""); if (ctxt) rowH = Math.max(rowH, measureH(ctxt, w * Number(ratios[ci3] || 0) - 1.5, (isGrp && ci3 >= 4 && ci3 < sizeEnd) ? sizeFont : bodyFont, kind !== "row", rowH)); }
        cx = ox;
        if (spanCols > 0) { var spanW = 0; for (var si = 0; si < spanCols; si++) spanW += w * Number(ratios[si] || 0); var spanLbl = isGrp ? String(cells[1] || "") : String(cells[spanCols - 1] || ""); if (spanLbl.length > 6) rowH = Math.max(rowH, measureH(spanLbl, spanW - 4, bodyFont, true, rowH)); drawTxt(spanLbl, cx + 2, y + 0.1, spanW - 4, rowH - 0.2, bodyFont, true, isGrp ? "left" : "right", true); cx += spanW; drawLine(cx, y, cx, y + rowH); }
        for (var ci4 = spanCols; ci4 < cols.length; ci4++) { var cw4 = w * Number(ratios[ci4] || 0); var al = aligns[ci4] === "left" ? "left" : (aligns[ci4] === "right" ? "right" : "center"); drawTxt(cells[ci4] || "", cx + 0.75, y + 0.1, cw4 - 1.5, rowH - 0.2, (isGrp && ci4 >= 4 && ci4 < sizeEnd) ? sizeFont : bodyFont, kind !== "row", al, true); cx += cw4; drawLine(cx, y, cx, y + rowH); }
        drawLine(ox, y, ox, y + rowH); drawLine(ox, y + rowH, ox + w, y + rowH); y += rowH;
      }
    }
    var settles = Array.isArray(p.settlements) ? p.settlements : [];
    if (settles.length > 0) {
      var sy = y + 2.5; if (cols.length === 0) { drawTxt("收退款明细（续页）", ox, sy, w, 9.0, 6.5, true, "left", false); sy += 10; }
      var sw = w * 0.58, scw = [sw * 0.10, sw * 0.24, sw * 0.40, sw * 0.26], sh = ["序号", "结算方式", "账号名称", "收款金额"], scx = ox;
      drawLine(ox, sy, ox + sw, sy); drawLine(ox, sy, ox, sy + baseRowH);
      for (var shi = 0; shi < 4; shi++) { drawTxt(sh[shi], scx + 1, sy + 0.1, scw[shi] - 2, baseRowH, bodyFont, true, "center", false); scx += scw[shi]; drawLine(scx, sy, scx, sy + baseRowH); }
      drawLine(ox, sy + baseRowH, ox + sw, sy + baseRowH); sy += baseRowH;
      for (var sti = 0; sti < settles.length; sti++) {
        var st = settles[sti] || {}, sv = [String(st.seq || ""), String(st.method || ""), String(st.account || ""), String(st.amount || "")], srH = baseRowH;
        for (var smi = 1; smi < 4; smi++) if (sv[smi].length > 4) srH = Math.max(srH, measureH(sv[smi], scw[smi] - 4, bodyFont, false, srH));
        scx = ox; for (var sfi = 0; sfi < 4; sfi++) { drawTxt(sv[sfi], scx + 2, sy + 0.1, scw[sfi] - 4, srH - 0.2, bodyFont, false, "center", true); scx += scw[sfi]; drawLine(scx, sy, scx, sy + srH); }
        drawLine(ox, sy, ox, sy + srH); drawLine(ox, sy + srH, ox + sw, sy + srH); sy += srH;
      }
    }
    var ay = y + 2.5, amts = Array.isArray(p.amountSummary) ? p.amountSummary : [];
    for (var ai = 0; ai < amts.length; ai++) { var aw = w * 0.40, ah = measureH(amts[ai], aw, 8.5, false, 11); drawTxt(amts[ai], ox + w * 0.60, ay, aw, ah, 8.5, false, "right", true); ay += ah; }
    if (Array.isArray(p.transferSummary) && p.transferSummary.length >= 2) { drawTxt(p.transferSummary[0], ox, y + 1.5, w * 0.7, 11, 8.5, false, "left", false); drawTxt(p.transferSummary[1], ox + w * 0.7, y + 1.5, w * 0.3, 11, 8.5, true, "right", false); }
    if (p.address) drawTxt(p.address, ox, maxY - 11, w, 11, 8.5, false, "left", false);
    $.NSGraphicsContext.restoreGraphicsState; var img = $.NSImage.alloc.initWithSize($.NSMakeSize(pageW, pageH)); img.addRepresentation(rep);
    var pdfPage = $.PDFPage.alloc.initWithImage(img); pdfPage.setBoundsForBox($.NSMakeRect(0, 0, pageW, pageH), $.kPDFDisplayBoxMediaBox); doc.insertPageAtIndex(pdfPage, pi);
  }
  var outData = doc.dataRepresentation; if (!outData || !outData.writeToFileAtomically(args[1], true)) throw new Error("Failed to write PDF");
}
`;
function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text); let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
const DEFAULT_ALLOWED_HTTPS_ORIGINS = ['https://1n5635n614.goho.co', 'https://100.91.40.86:18443'] as const;
function canonicalHttpsOrigin(raw?: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.origin !== raw || url.username || url.password) return null;
    if (!/^https:\/\/[A-Za-z0-9.\-[\]:]+$/.test(url.origin)) return null;
    return url.origin;
  } catch { return null; }
}
function resolveAllowedHttpsOrigins(currentOrigin?: string): readonly string[] {
  const extra = canonicalHttpsOrigin(currentOrigin);
  return extra && !DEFAULT_ALLOWED_HTTPS_ORIGINS.includes(extra as typeof DEFAULT_ALLOWED_HTTPS_ORIGINS[number])
    ? [...DEFAULT_ALLOWED_HTTPS_ORIGINS, extra]
    : [...DEFAULT_ALLOWED_HTTPS_ORIGINS];
}
export function buildLocalPrintHelperScript(platform: 'windows' | 'macos', currentOrigin: string | undefined = typeof globalThis.location === 'object' ? globalThis.location.origin : undefined): { readonly filename: string; readonly content: string } {
  const allowedOrigins = resolveAllowedHttpsOrigins(currentOrigin);
  const quotedOrigins = allowedOrigins.map(o => `'${o}'`).join(',');
  if (platform === 'windows') {
    const ps1 = WINDOWS_PS1.replace('__NAIJUE_ALLOWED_ORIGINS_PS__', quotedOrigins);
    const b64 = toBase64Utf8('\uFEFF' + ps1);
    const content = [
      '@echo off',
      'chcp 65001 >nul',
      'set "NAIJUE_BAT_SRC=%~f0"',
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';New-Item -ItemType Directory -Force -Path $dir|Out-Null;$up=$false;try{$t=[System.Net.Sockets.TcpClient]::new(\'127.0.0.1\',19877);$t.Close();$up=$true}catch{};if($up){$h=$null;try{$h=Invoke-RestMethod -Uri \'http://127.0.0.1:19877/health\' -TimeoutSec 20}catch{exit 1};if($h.service -ne \'naijue-print-helper\'){exit 1};try{Invoke-RestMethod -Method Post -Uri \'http://127.0.0.1:19877/shutdown\' -Headers @{\'X-Naijue-Print\'=\'1\'} -TimeoutSec 20|Out-Null}catch{exit 1}};exit 0" || (echo 19877 端口正忙或被其他程序占用，请等待当前打印完成或关闭占用程序后重试 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$pf=Join-Path $dir \'helper.pid\';$busy=$false;for($w=0;$w -lt 15;$w++){$busy=$false;try{$c=[System.Net.Sockets.TcpClient]::new(\'127.0.0.1\',19877);$c.Close();$busy=$true}catch{};if(-not $busy){break};Start-Sleep -Milliseconds 200};if($busy){exit 1};if(Test-Path -LiteralPath $pf){Remove-Item -LiteralPath $pf -Force -ErrorAction SilentlyContinue};exit 0" || (echo 旧版小助手尚未退出或 19877 端口被占用，请稍后重试 & pause & exit /b 1)',
      `powershell -NoProfile -Command "$ErrorActionPreference='Stop';$dir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'NaijuePrintHelper';$af=Join-Path $dir 'allowed-origins.txt';$set=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal);if(Test-Path -LiteralPath $af){foreach($ln in (Get-Content -LiteralPath $af -ErrorAction SilentlyContinue)){$t=$ln.Trim();if($t -match '^https://[A-Za-z0-9.\\-\\[\\]:]+$'){[void]$set.Add($t)}}};foreach($o in @(${quotedOrigins})){[void]$set.Add($o)};[IO.File]::WriteAllLines($af,[string[]]$set,[Text.Encoding]::ASCII);exit 0" || (echo 写入允许来源列表失败 & pause & exit /b 1)`,
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$lines=Get-Content -LiteralPath $env:NAIJUE_BAT_SRC;$i=[Array]::IndexOf($lines,\'::NAIJUE_B64_START::\');if($i -lt 0){exit 1};$b64=($lines[($i+1)..($lines.Length-1)] -join \'\');[IO.File]::WriteAllBytes((Join-Path $dir \'print-helper.ps1\'),[Convert]::FromBase64String($b64));exit 0" || (echo 写入本机打印小助手失败 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$ps1=Join-Path $dir \'print-helper.ps1\';$vbs=Join-Path ([Environment]::GetFolderPath(\'Startup\')) \'NaijuePrintHelper.vbs\';$q=[string][char]34;$psExe=Join-Path $env:WINDIR \'SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe\';if(-not (Test-Path -LiteralPath $psExe)){$psExe=\'powershell\'};$cmd=$psExe+\' -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \'+$q+$q+$ps1.Replace($q,$q+$q)+$q+$q;[IO.File]::WriteAllText($vbs,\'CreateObject(\'+$q+\'Wscript.Shell\'+$q+\').Run \'+$q+$cmd+$q+\', 0, False\',[Text.Encoding]::Unicode);Start-Process wscript.exe -ArgumentList ($q+$vbs+$q);exit 0" || (echo 启动本机打印小助手失败 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$pf=Join-Path $dir \'helper.pid\';$ok=$false;for($t=0;$t -lt 15;$t++){Start-Sleep -Milliseconds 300;try{if(-not (Test-Path -LiteralPath $pf)){continue};$want=[int](Get-Content -LiteralPath $pf -ErrorAction Stop|Select-Object -First 1);$r=Invoke-RestMethod -Uri \'http://127.0.0.1:19877/health\' -TimeoutSec 1;if($r.ok -and $r.service -eq \'naijue-print-helper\' -and [int]$r.pid -eq $want){$ok=$true;break}}catch{}};if(-not $ok){exit 1};exit 0" || (echo 新版本机打印小助手未能监听 19877 端口 & pause & exit /b 1)',
      'echo 奈爵本机打印小助手已安装并启动（开机自动在后台运行），现在回到网页点击「重新检测」即可。',
      'pause',
      'exit /b 0',
      '::NAIJUE_B64_START::',
      ...(b64.match(/.{1,76}/g) ?? []),
    ].join('\r\n') + '\r\n';
    return { filename: '奈爵本机打印小助手-Windows一键安装.bat', content };
  }
  const perlSrc = MAC_PERL.replace('__NAIJUE_ALLOWED_ORIGINS_PL__', quotedOrigins);
  const shOrigins = allowedOrigins.map(o => `'${o}'`).join(' ');
  const perlB64 = toBase64Utf8(perlSrc), jxaB64 = toBase64Utf8(MAC_JXA);
  const content = `#!/usr/bin/env bash
set -euo pipefail
DIR="$HOME/Library/Application Support/NaijuePrintHelper"; PLIST="$HOME/Library/LaunchAgents/com.naijue.print-helper.plist"
if /usr/bin/perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(PeerAddr=>"127.0.0.1",PeerPort=>19877,Proto=>"tcp",Timeout=>0.2)?0:1)'; then
  CUR_BODY="$(/usr/bin/curl -fsS --max-time 20 http://127.0.0.1:19877/health 2>/dev/null || true)"
  if [ -z "$CUR_BODY" ] || ! /usr/bin/perl -MJSON::PP -e 'my $d=eval{decode_json($ARGV[0])}; exit(($d && $d->{ok} && ($d->{service}//"") eq "naijue-print-helper")?0:1)' "$CUR_BODY"; then echo "19877 端口正忙或已被其他程序占用，请等待当前打印完成或关闭占用程序后重试。" >&2; exit 1; fi
  if ! /usr/bin/curl -fsS -X POST -H 'X-Naijue-Print: 1' --max-time 20 http://127.0.0.1:19877/shutdown >/dev/null 2>&1; then echo "旧版打印小助手尚未响应退出，请等待当前打印完成后重试。" >&2; exit 1; fi
fi
BUSY=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if /usr/bin/perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(PeerAddr=>"127.0.0.1",PeerPort=>19877,Proto=>"tcp",Timeout=>0.2)?0:1)'; then BUSY=1; sleep 0.2; else BUSY=0; break; fi
done
if [ "$BUSY" -eq 1 ]; then echo "旧版小助手尚未退出或 19877 端口被占用，请稍后重试。" >&2; exit 1; fi
UID_VAL="$(id -u)"
launchctl bootout "gui/$UID_VAL/com.naijue.print-helper" 2>/dev/null || launchctl bootout "gui/$UID_VAL" "$PLIST" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"; rm -f "$DIR/helper.pid"
printf '%s\\n' ${shOrigins} >> "$DIR/allowed-origins.txt"; sort -u "$DIR/allowed-origins.txt" -o "$DIR/allowed-origins.txt"
printf '%s' '${perlB64}' | /usr/bin/base64 -d > "$DIR/server.pl"; printf '%s' '${jxaB64}' | /usr/bin/base64 -d > "$DIR/render_pdf.js"
/usr/bin/perl -e 'my ($srv, $out) = @ARGV; for ($srv) { s/&/&amp;/g; s/</&lt;/g; s/>/&gt;/g; s/"/&quot;/g; } open my $fh, ">", $out or die $!; print $fh qq{<?xml version="1.0" encoding="UTF-8"?>\\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\\n<plist version="1.0"><dict><key>Label</key><string>com.naijue.print-helper</string><key>ProgramArguments</key><array><string>/usr/bin/perl</string><string>$srv</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ExitTimeOut</key><integer>30</integer></dict></plist>\\n}; close $fh or die $!;' "$DIR/server.pl" "$PLIST"
/usr/bin/plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "gui/$UID_VAL" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
OK=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if [ -s "$DIR/helper.pid" ]; then
    WANT_PID="$(cat "$DIR/helper.pid")"; BODY="$(/usr/bin/curl -fsS --max-time 1 http://127.0.0.1:19877/health 2>/dev/null || true)"
    if [ -n "$BODY" ] && /usr/bin/perl -MJSON::PP -e 'my $d=eval{decode_json($ARGV[0])}; exit(($d && $d->{ok} && ($d->{service}//"") eq "naijue-print-helper" && int($d->{pid}//0)==int($ARGV[1]))?0:1)' "$BODY" "$WANT_PID"; then OK=1; break; fi
  fi
  sleep 0.3
done
if [ "$OK" -ne 1 ]; then echo "本机打印小助手未能监听 19877 端口，请检查系统权限后重试。" >&2; exit 1; fi
echo "奈爵本机打印小助手已启动并设置开机自启，请回到浏览器点击「重新检测」。"
`;
  return { filename: 'naijue-print-helper-mac.sh', content };
}
export const MAC_HELPER_INSTALL_COMMAND = 'bash ~/Downloads/naijue-print-helper-mac.sh';

async function sha256HexUtf8(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
export async function selfUpdateLocalPrintHelper(bridge: LocalPrintBridgeStatus, currentOrigin: string | undefined = typeof globalThis.location === 'object' ? globalThis.location.origin : undefined): Promise<LocalPrintBridgeStatus> {
  if (!bridge.connected || !bridge.canSelfUpdate) throw new Error('当前本机小助手版本暂不支持在线自升级，请先下载安装一次新版小助手');
  const quotedOrigins = resolveAllowedHttpsOrigins(currentOrigin).map(o => `'${o}'`).join(',');
  let body: Record<string, string>;
  if (bridge.platform === 'darwin') {
    const perlSrc = MAC_PERL.replace('__NAIJUE_ALLOWED_ORIGINS_PL__', quotedOrigins);
    body = { scriptBase64: toBase64Utf8(perlSrc), sha256: await sha256HexUtf8(perlSrc), jxaBase64: toBase64Utf8(MAC_JXA), jxaSha256: await sha256HexUtf8(MAC_JXA) };
  } else {
    const ps1 = '\uFEFF' + WINDOWS_PS1.replace('__NAIJUE_ALLOWED_ORIGINS_PS__', quotedOrigins);
    body = { scriptBase64: toBase64Utf8(ps1), sha256: await sha256HexUtf8(ps1) };
  }
  const res = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/self-update`, { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json', 'X-Naijue-Print': '1' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !data?.ok) throw new Error(data?.error || `在线升级失败（HTTP ${res.status}）`);
  for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, i === 0 ? 900 : 400)); const next = await probeLocalPrintBridge(); if (next.connected) return next; }
  throw new Error('小助手正在重启中，请稍候点击「重新检测」确认');
}
export function downloadLocalPrintHelper(platform: 'windows' | 'macos'): void {
  const { filename, content } = buildLocalPrintHelperScript(platform), url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.hidden = true; document.body.append(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
