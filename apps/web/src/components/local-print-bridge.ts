import type { SlipPrintConfig, SlipPrintDocument, SlipRenderedPage } from './slip-print.ts';
import { clampSlipConfig, formatSlipSubtotalLabel, resolveSlipTitle, slipVoidNotice } from './slip-print.ts';

export const LOCAL_PRINT_BRIDGE_URL = 'http://127.0.0.1:19877';
export interface LocalPrinterInfo { readonly name: string; readonly isDefault: boolean; }
export interface LocalPrintBridgeStatus { readonly connected: boolean; readonly platform?: string; readonly printers: readonly LocalPrinterInfo[]; }
export interface LocalPrintBridgePagePayload {
  readonly title: string; readonly voidNotice: string; readonly pageLabel: string; readonly isGoodsPage: boolean;
  readonly meta: readonly (readonly [string, string])[]; readonly columns: readonly string[];
  readonly alignments: readonly ('left' | 'center' | 'right')[]; readonly widthsRatio: readonly number[];
  readonly rows: readonly { readonly kind: 'group' | 'row' | 'total'; readonly cells: readonly string[] }[];
  readonly settlements: readonly { readonly seq: string; readonly method: string; readonly account: string; readonly amount: string }[];
  readonly amountSummary: readonly string[]; readonly transferSummary: readonly [string, string] | null;
  readonly address: string; readonly footer: readonly string[];
}
export interface LocalPrintBridgeRequest {
  readonly printerName: string; readonly jobTitle: string; readonly offsetXMm: number; readonly offsetYMm: number;
  readonly pages: readonly LocalPrintBridgePagePayload[];
}

export async function probeLocalPrintBridge(signal?: AbortSignal): Promise<LocalPrintBridgeStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 700);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/health`, {
      method: 'GET',
      mode: 'cors',
      headers: { 'X-Naijue-Print': '1' },
      signal: combined,
    });
    if (!response.ok) return { connected: false, printers: [] };
    const data = await response.json() as { ok?: boolean; service?: string; platform?: string; printers?: unknown };
    if (!data?.ok || data.service !== 'naijue-print-helper' || !Array.isArray(data.printers)) return { connected: false, printers: [] };
    const printers: LocalPrinterInfo[] = [];
    for (const item of data.printers) {
      if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
        const name = ((item as { name: string }).name).trim();
        if (name) printers.push({ name, isDefault: Boolean((item as { isDefault?: unknown }).isDefault) });
      }
    }
    return {
      connected: true,
      ...(typeof data.platform === 'string' ? { platform: data.platform } : {}),
      printers,
    };
  } catch {
    return { connected: false, printers: [] };
  } finally {
    clearTimeout(timer);
  }
}

export function buildLocalPrintBridgeRequest(
  slip: SlipPrintDocument,
  pages: readonly SlipRenderedPage[],
  config: SlipPrintConfig,
  printerName: string,
): LocalPrintBridgeRequest {
  const cfg = clampSlipConfig(config);
  const title = resolveSlipTitle(slip, cfg);
  const voidNotice = slipVoidNotice(slip) ?? '';
  const showPrice = slip.kind === 'sales' && !cfg.hideSalesPrice;
  const fixedTotal = showPrice ? 124 : 103;
  const sizeW = (209 - fixedTotal) / slip.slotCount;
  const widths = [
    7.5,
    showPrice ? 30 : 41,
    showPrice ? 19.5 : 22.5,
    showPrice ? 18 : 20,
    ...Array.from({ length: slip.slotCount }, () => sizeW),
    12,
    ...(showPrice ? [16.5, 20.5] : []),
  ];
  const sumW = widths.reduce((a, b) => a + b, 0);
  const widthsRatio = widths.map(w => Number((w / sumW).toFixed(4)));
  const alignments: readonly ('left' | 'center' | 'right')[] = [
    'center', 'left', 'center', 'center',
    ...Array.from({ length: slip.slotCount }, () => 'center' as const),
    'center',
    ...(showPrice ? ['right' as const, 'right' as const] : []),
  ];

  const payloadPages: LocalPrintBridgePagePayload[] = pages.map(page => {
    const columns = page.isGoodsPage ? ['序', '存货名称', '款号', '颜色/版型', ...page.headerSizes, '数量', ...(showPrice ? ['单价', '金额'] : [])] : [];
    const rows: { kind: 'group' | 'row' | 'total'; cells: string[] }[] = [];
    if (page.isGoodsPage) {
      if (page.entries.length === 0) {
        rows.push({ kind: 'row', cells: ['', '没有已记录明细', ...Array.from({ length: columns.length - 2 }, () => '')] });
      } else {
        for (const entry of page.entries) {
          if (entry.kind === 'group') {
            rows.push({
              kind: 'group',
              cells: ['', `尺码组切换：${entry.label}`, '', '', ...entry.sizes, '小计', ...(showPrice ? ['单价', '金额'] : [])],
            });
          } else {
            const r = entry.row;
            rows.push({
              kind: 'row',
              cells: [
                String(entry.seq), r.productName, r.productCode, r.colorLabel,
                ...r.quantities, r.rowQuantity,
                ...(showPrice ? [r.unitPrice ?? '', r.rowAmount ?? ''] : []),
              ],
            });
          }
        }
      }
      const subtotalLabel = formatSlipSubtotalLabel(slip, page, showPrice);
      rows.push({
        kind: 'total',
        cells: [
          ...Array.from({ length: 3 + slip.slotCount }, () => ''),
          subtotalLabel,
          page.pageQuantity,
          ...(showPrice ? ['', page.pageAmountText ?? ''] : []),
        ],
      });
    }

    const meta: [string, string][] = slip.kind === 'sales' && slip.sales
      ? [
        ['单据日期', slip.businessDate],
        ['单据编号', slip.number],
        ['仓库', slip.sales.warehouseName],
        ['客户', slip.sales.customerName],
        ...(showPrice ? [['抹零', slip.sales.orderDiscountText] as [string, string]] : []),
        ['备注', slip.note || '—'],
      ]
      : [
        ['单据日期', slip.businessDate],
        ['单据编号', slip.number],
        ['备注', slip.note || '—'],
        ['调出仓库', slip.transfer?.fromWarehouseName ?? '未记录'],
        ['调入仓库', slip.transfer?.toWarehouseName ?? '未记录'],
      ];

    const settlements = page.settlements.map(s => ({ seq: String(s.seq), method: s.methodName, account: s.accountName, amount: s.amountText }));
    const amountSummary = page.isLastPage && showPrice && slip.sales
      ? [`整单商品金额：${slip.sales.grossAmountText}`, `抹零优惠：${slip.sales.orderDiscountText}  应结金额：${slip.sales.netDueText}`]
      : [];
    const transferSummary: [string, string] | null = page.isLastPage && slip.kind === 'transfer' && slip.transfer
      ? [slip.transfer.summaryText ? `商品汇总：${slip.transfer.summaryText}` : '', `整单调拨总数：${slip.totalQuantity} 件`]
      : null;

    return {
      title,
      voidNotice,
      pageLabel: `第 ${page.pageIndex + 1} / ${page.totalPages} 页`,
      isGoodsPage: page.isGoodsPage,
      meta,
      columns,
      alignments,
      widthsRatio,
      rows,
      settlements,
      amountSummary,
      transferSummary,
      address: slip.kind === 'sales' && cfg.showAddress ? cfg.addressText.trim() : '',
      footer: slip.kind === 'sales' && slip.sales
        ? [`制单人：${slip.makerName}`, `打印人：${slip.sales.printerUserName}`, '签收人：________________']
        : [`制单人：${slip.makerName}`, `审核人：${slip.transfer?.auditorName ?? '—'}`, '签收人：________________'],
    };
  });

  return {
    printerName,
    jobTitle: `${slip.number}-${title}`,
    offsetXMm: cfg.offsetXMm,
    offsetYMm: cfg.offsetYMm,
    pages: payloadPages,
  };
}

export async function sendToLocalPrintBridge(payload: LocalPrintBridgeRequest, signal?: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/print`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'X-Naijue-Print': '1' },
      body: JSON.stringify(payload),
      signal: combined,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(text || `本机打印小助手返回错误（${response.status}）`);
    }
  } finally {
    clearTimeout(timer);
  }
}

const WINDOWS_PS1 = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$listener=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,19877)
$listener.Start()
if($PSScriptRoot){[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'helper.pid'),[string]$PID,[System.Text.Encoding]::ASCII)}
function Write-Http($stream,$code,$reason,$origin,$bodyObj){
  $o=if($origin){$origin}else{'*'}
  $bodyBytes=if($null -ne $bodyObj){[System.Text.Encoding]::UTF8.GetBytes(($bodyObj|ConvertTo-Json -Depth 12 -Compress))}else{[byte[]]@()}
  $hdr="HTTP/1.1 $code $reason\`r\`nAccess-Control-Allow-Origin: $o\`r\`nAccess-Control-Allow-Methods: GET, POST, OPTIONS\`r\`nAccess-Control-Allow-Headers: Content-Type, X-Naijue-Print\`r\`nAccess-Control-Allow-Private-Network: true\`r\`nContent-Type: application/json; charset=utf-8\`r\`nContent-Length: $($bodyBytes.Length)\`r\`nConnection: close\`r\`n\`r\`n"
  $hdrBytes=[System.Text.Encoding]::ASCII.GetBytes($hdr)
  $stream.Write($hdrBytes,0,$hdrBytes.Length)
  if($bodyBytes.Length -gt 0){$stream.Write($bodyBytes,0,$bodyBytes.Length)}
  $stream.Flush()
}
function Read-HttpRequest($stream){
  $ms=[System.IO.MemoryStream]::new(); $buf=New-Object byte[] 4096; $hdrEnd=-1
  while($hdrEnd -lt 0){
    $n=$stream.Read($buf,0,$buf.Length); if($n -le 0){return $null}
    $ms.Write($buf,0,$n); $all=$ms.ToArray()
    for($i=0;$i -le $all.Length-4;$i++){if($all[$i] -eq 13 -and $all[$i+1] -eq 10 -and $all[$i+2] -eq 13 -and $all[$i+3] -eq 10){$hdrEnd=$i+4;break}}
    if($all.Length -gt 65536){throw 'Header too large'}
  }
  $all=$ms.ToArray(); $hdrText=[System.Text.Encoding]::ASCII.GetString($all,0,$hdrEnd)
  $lines=$hdrText -split "\`r\`n"; $parts=$lines[0] -split ' '
  $headers=@{}; for($i=1;$i -lt $lines.Count;$i++){$ln=$lines[$i]; $idx=$ln.IndexOf(':'); if($idx -gt 0){$headers[$ln.Substring(0,$idx).Trim().ToLower()]=$ln.Substring($idx+1).Trim()}}
  $cl=if($headers.ContainsKey('content-length')){[int]$headers['content-length']}else{0}
  $bodyMs=[System.IO.MemoryStream]::new()
  if($all.Length -gt $hdrEnd){$bodyMs.Write($all,$hdrEnd,$all.Length-$hdrEnd)}
  while($bodyMs.Length -lt $cl){$n=$stream.Read($buf,0,$buf.Length); if($n -le 0){break}; $bodyMs.Write($buf,0,$n)}
  return @{method=$parts[0];path=$parts[1].Split('?')[0];headers=$headers;body=[System.Text.Encoding]::UTF8.GetString($bodyMs.ToArray())}
}
function Print-SlipJob($job){
  $doc=[System.Drawing.Printing.PrintDocument]::new()
  if($job.printerName){$doc.PrinterSettings.PrinterName=[string]$job.printerName}
  $doc.DocumentName=[string]$job.jobTitle
  $doc.DefaultPageSettings.PaperSize=[System.Drawing.Printing.PaperSize]::new('Naijue241x140',949,551)
  $doc.DefaultPageSettings.Margins=[System.Drawing.Printing.Margins]::new(0,0,0,0)
  $pages=@($job.pages); $script:idx=0
  $mmToUnit=100.0/25.4
  $doc.add_PrintPage({
    param($s,$e)
    $p=$pages[$script:idx]; $g=$e.Graphics; $g.PageUnit=[System.Drawing.GraphicsUnit]::Display
    $ox=(16.0+[double]$job.offsetXMm)*$mmToUnit; $oy=(5.5+[double]$job.offsetYMm)*$mmToUnit
    $w=209.0*$mmToUnit; $h=129.0*$mmToUnit; $pen=[System.Drawing.Pen]::new([System.Drawing.Color]::Black,0.8)
    $brush=[System.Drawing.Brushes]::Black
    $fTitle=[System.Drawing.Font]::new('SimSun',15,[System.Drawing.FontStyle]::Bold)
    $fMeta=[System.Drawing.Font]::new('SimSun',9,[System.Drawing.FontStyle]::Regular)
    $fHead=[System.Drawing.Font]::new('SimSun',8.5,[System.Drawing.FontStyle]::Bold)
    $fSizeHead=[System.Drawing.Font]::new('SimSun',7.5,[System.Drawing.FontStyle]::Bold)
    $fCell=[System.Drawing.Font]::new('SimSun',8.5,[System.Drawing.FontStyle]::Regular)
    $sfC=[System.Drawing.StringFormat]::new(); $sfC.Alignment='Center'; $sfC.LineAlignment='Center'; $sfC.Trimming='EllipsisCharacter'; $sfC.FormatFlags='NoWrap'
    $sfL=[System.Drawing.StringFormat]::new(); $sfL.Alignment='Near'; $sfL.LineAlignment='Center'; $sfL.Trimming='EllipsisCharacter'; $sfL.FormatFlags='NoWrap'
    $sfR=[System.Drawing.StringFormat]::new(); $sfR.Alignment='Far'; $sfR.LineAlignment='Center'; $sfR.Trimming='EllipsisCharacter'; $sfR.FormatFlags='NoWrap'
    $sfLW=[System.Drawing.StringFormat]::new(); $sfLW.Alignment='Near'; $sfLW.LineAlignment='Center'
    $sfCW=[System.Drawing.StringFormat]::new(); $sfCW.Alignment='Center'; $sfCW.LineAlignment='Center'
    $sfRW=[System.Drawing.StringFormat]::new(); $sfRW.Alignment='Far'; $sfRW.LineAlignment='Center'
    $g.DrawString([string]$p.title,$fTitle,$brush,[System.Drawing.RectangleF]::new($ox,$oy,$w,24),$sfC)
    $g.DrawString([string]$p.pageLabel,$fCell,$brush,[System.Drawing.RectangleF]::new($ox,$oy+4,$w,18),$sfR)
    $y=$oy+26
    if([string]$p.voidNotice){$g.DrawRectangle($pen,$ox,$y,$w,16); $g.DrawString([string]$p.voidNotice,$fHead,$brush,[System.Drawing.RectangleF]::new($ox,$y,$w,16),$sfC); $y+=18}
    $meta=@($p.meta)
    for($m=0;$m -lt $meta.Count;$m++){
      $col=$m%3; $row=[math]::Floor($m/3); $mx=$ox+$col*($w/3); $mw=$w/3
      if($meta.Count -eq 5 -and $m -eq 4){$mw=2*$w/3}
      $g.DrawString(($meta[$m][0]+'：'+$meta[$m][1]),$fMeta,$brush,[System.Drawing.RectangleF]::new($mx,$y+$row*16,$mw,16),$sfL)
    }
    $y+=34; $ratios=@($p.widthsRatio); $cols=@($p.columns); $baseRowH=18
    if($cols.Count -gt 0){
      $sizeEnd=if($p.alignments[$cols.Count-1] -eq 'right'){[math]::Max(4,$cols.Count-3)}else{[math]::Max(4,$cols.Count-1)}
      $headH=$baseRowH
      for($c=4;$c -lt $cols.Count;$c++){
        $txt=[string]$cols[$c]; $hf=if($c -lt $sizeEnd){$fSizeHead}else{$fHead}
        if($txt.Length -gt 3){
          $cw=[math]::Max(10.0,($w*[double]$ratios[$c])-2); $sz=$g.MeasureString($txt,$hf,[int]$cw)
          if(($sz.Height+4) -gt $headH){$headH=[math]::Ceiling($sz.Height+4)}
        }
      }
      $cx=$ox
      for($c=0;$c -lt $cols.Count;$c++){
        $cw=$w*[double]$ratios[$c]; $rect=[System.Drawing.RectangleF]::new($cx+1,$y,$cw-2,$headH)
        $g.DrawRectangle($pen,$cx,$y,$cw,$headH)
        $hf=if($c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$fHead}
        $hsf=if($c -ge 4){$sfCW}else{$sfC}
        $g.DrawString([string]$cols[$c],$hf,$brush,$rect,$hsf); $cx+=$cw
      }
      $y+=$headH
      foreach($r in @($p.rows)){
        $cells=@($r.cells); $font=if($r.kind -eq 'row'){$fCell}else{$fHead}; $rowH=$baseRowH
        $isTot=($r.kind -eq 'total'); $isGrp=($r.kind -eq 'group')
        $spanCols=if($isTot){$sizeEnd}elseif($isGrp){[math]::Min(4,$cols.Count)}else{0}
        for($c=1;$c -lt $cols.Count;$c++){
          if(($isTot -or $isGrp) -and $c -lt $spanCols){continue}
          $txt=[string]$cells[$c]; $cf=if($isGrp -and $c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$font}
          if($txt.Length -gt 3){
            $cw=[math]::Max(10.0,($w*[double]$ratios[$c])-2); $sz=$g.MeasureString($txt,$cf,[int]$cw)
            if(($sz.Height+4) -gt $rowH){$rowH=[math]::Ceiling($sz.Height+4)}
          }
        }
        $cx=$ox
        if(($isTot -or $isGrp) -and $spanCols -gt 0){
          $spanW=0.0; for($c=0;$c -lt $spanCols;$c++){$spanW+=$w*[double]$ratios[$c]}
          $spanTxt=if($isGrp){[string]$cells[1]}else{[string]$cells[$spanCols-1]}
          if($spanTxt.Length -gt 6){$sz=$g.MeasureString($spanTxt,$font,[int]([math]::Max(10.0,$spanW-4))); if(($sz.Height+4) -gt $rowH){$rowH=[math]::Ceiling($sz.Height+4)}}
          $g.DrawRectangle($pen,$cx,$y,$spanW,$rowH)
          $spanSf=if($isGrp){$sfLW}else{$sfRW}
          $g.DrawString($spanTxt,$font,$brush,[System.Drawing.RectangleF]::new($cx+2,$y,$spanW-4,$rowH),$spanSf)
          $cx+=$spanW
        }
        for($c=$spanCols;$c -lt $cols.Count;$c++){
          $cw=$w*[double]$ratios[$c]; $rect=[System.Drawing.RectangleF]::new($cx+1,$y,$cw-2,$rowH)
          $g.DrawRectangle($pen,$cx,$y,$cw,$rowH)
          $al=$p.alignments[$c]
          $cf=if($isGrp -and $c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$font}
          $sf=if($al -eq 'left'){$sfLW}elseif($al -eq 'right'){$sfRW}else{$sfCW}
          $g.DrawString([string]$cells[$c],$cf,$brush,$rect,$sf); $cx+=$cw
        }
        $y+=$rowH
      }
    }
    if(@($p.settlements).Count -gt 0){
      $sy=$y+6; if($cols.Count -eq 0){$g.DrawString('收退款明细（续页）',$fHead,$brush,[System.Drawing.RectangleF]::new($ox,$sy,$w,16),$sfL); $sy+=16}
      $sw=$w*0.58; $scw=@(($sw*0.10),($sw*0.24),($sw*0.40),($sw*0.26)); $sh=@('序号','结算方式','账号名称','收款金额')
      $cx=$ox; for($c=0;$c -lt 4;$c++){$g.DrawRectangle($pen,$cx,$sy,$scw[$c],16); $g.DrawString($sh[$c],$fHead,$brush,[System.Drawing.RectangleF]::new($cx,$sy,$scw[$c],16),$sfC); $cx+=$scw[$c]}
      $sy+=16
      foreach($st in @($p.settlements)){
        $sv=@([string]$st.seq,[string]$st.method,[string]$st.account,[string]$st.amount); $srH=16
        for($c=1;$c -lt 4;$c++){if($sv[$c].Length -gt 4){$sz=$g.MeasureString($sv[$c],$fCell,[int]([math]::Max(10.0,$scw[$c]-4))); if(($sz.Height+4) -gt $srH){$srH=[math]::Ceiling($sz.Height+4)}}}
        $cx=$ox; for($c=0;$c -lt 4;$c++){$g.DrawRectangle($pen,$cx,$sy,$scw[$c],$srH); $sf=if($c -eq 2){$sfLW}elseif($c -eq 3){$sfRW}else{$sfCW}; $g.DrawString($sv[$c],$fCell,$brush,[System.Drawing.RectangleF]::new($cx+2,$sy,$scw[$c]-4,$srH),$sf); $cx+=$scw[$c]}
        $sy+=$srH
      }
    }
    $ay=$y+8; foreach($line in @($p.amountSummary)){
      $aw=$w*0.40; $sz=$g.MeasureString([string]$line,$fMeta,[int]([math]::Max(20.0,$aw))); $ah=[math]::Max(16,[math]::Ceiling($sz.Height+2))
      $g.DrawString([string]$line,$fMeta,$brush,[System.Drawing.RectangleF]::new($ox+$w*0.60,$ay,$aw,$ah),$sfRW); $ay+=$ah
    }
    if($p.transferSummary){
      $g.DrawString([string]$p.transferSummary[0],$fMeta,$brush,[System.Drawing.RectangleF]::new($ox,$y+6,$w*0.7,16),$sfL)
      $g.DrawString([string]$p.transferSummary[1],$fHead,$brush,[System.Drawing.RectangleF]::new($ox+$w*0.7,$y+6,$w*0.3,16),$sfR)
    }
    $fy=$oy+$h-16
    if($p.address){$g.DrawString([string]$p.address,$fMeta,$brush,[System.Drawing.RectangleF]::new($ox,$fy-17,$w,16),$sfL)}
    $ft=@($p.footer); for($i=0;$i -lt $ft.Count;$i++){$g.DrawString([string]$ft[$i],$fMeta,$brush,[System.Drawing.RectangleF]::new($ox+$i*($w/3),$fy,$w/3,16),$sfL)}
    $script:idx++; $e.HasMorePages=($script:idx -lt $pages.Count)
  })
  $doc.Print(); $doc.Dispose()
}
while($true){
  $client=$listener.AcceptTcpClient()
  $origin=$null; $stream=$null
  try{
    $client.ReceiveTimeout=10000; $client.SendTimeout=10000; $stream=$client.GetStream()
    $req=Read-HttpRequest $stream; if($null -eq $req){continue}
    $origin=$req.headers['origin']
    if($req.method -eq 'OPTIONS'){Write-Http $stream 204 'No Content' $origin $null; continue}
    if($req.method -eq 'GET' -and $req.path -eq '/health'){
      $def=[System.Drawing.Printing.PrinterSettings]::new().PrinterName
      $list=@(); foreach($n in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters){$list+=@{name=[string]$n;isDefault=([string]$n -eq $def)}}
      Write-Http $stream 200 'OK' $origin @{ok=$true;service='naijue-print-helper';platform='win32';pid=$PID;printers=$list}; continue
    }
    if($req.method -eq 'POST' -and $req.path -eq '/shutdown'){
      if($req.headers['x-naijue-print'] -ne '1'){Write-Http $stream 403 'Forbidden' $origin @{ok=$false;error='FORBIDDEN'}; continue}
      Write-Http $stream 200 'OK' $origin @{ok=$true}; $client.Close(); $listener.Stop(); exit 0
    }
    if($req.method -eq 'POST' -and $req.path -eq '/print'){
      if($req.headers['x-naijue-print'] -ne '1'){Write-Http $stream 403 'Forbidden' $origin @{ok=$false;error='FORBIDDEN'}; continue}
      $job=$req.body|ConvertFrom-Json; Print-SlipJob $job
      Write-Http $stream 200 'OK' $origin @{ok=$true}; continue
    }
    Write-Http $stream 404 'Not Found' $origin @{ok=$false;error='NOT_FOUND'}
  }catch{if($null -ne $stream){try{Write-Http $stream 500 'Internal Server Error' $origin @{ok=$false;error=$_.Exception.Message}}catch{}}}
  finally{$client.Close()}
}`;

const MAC_PERL = `use strict;
use warnings;
use utf8;
use IO::Select;
use IO::Socket::INET;
use JSON::PP qw(decode_json encode_json);
use Encode qw(decode_utf8 encode_utf8);
use File::Temp qw(tempfile);
$SIG{PIPE} = 'IGNORE';
my $stopping = 0;
$SIG{TERM} = $SIG{INT} = sub { $stopping = 1; };
my $PORT = 19877;
my $BASE = ($ENV{HOME} || '') . '/Library/Application Support/NaijuePrintHelper';
my $JXA = "$BASE/render_pdf.js";
sub list_printers {
  my $def = '';
  if (open(my $dfh, '-|', '/usr/bin/lpstat', '-d')) {
    while (my $ln = <$dfh>) { $ln = decode_utf8($ln); if ($ln =~ /[:：]\\s*(\\S+)\\s*$/) { $def = $1; last; } }
    close $dfh;
  }
  my @printers;
  if (open(my $efh, '-|', '/usr/bin/lpstat', '-e')) {
    while (my $ln = <$efh>) {
      $ln = decode_utf8($ln); $ln =~ s/^\\s+|\\s+$//g; next unless length $ln;
      push @printers, { name => $ln, isDefault => ($ln eq $def ? JSON::PP::true : JSON::PP::false) };
    }
    close $efh;
  }
  return \\@printers;
}
sub write_http {
  my ($c, $code, $reason, $origin, $obj) = @_;
  my $o = (defined $origin && length $origin) ? $origin : '*';
  my $body = defined $obj ? encode_json($obj) : '';
  print $c "HTTP/1.1 $code $reason\\r\\nAccess-Control-Allow-Origin: $o\\r\\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\\r\\nAccess-Control-Allow-Headers: Content-Type, X-Naijue-Print\\r\\nAccess-Control-Allow-Private-Network: true\\r\\nContent-Type: application/json; charset=utf-8\\r\\nContent-Length: " . length($body) . "\\r\\nConnection: close\\r\\n\\r\\n" . $body;
}
sub read_req {
  my ($c) = @_;
  my ($raw, $hdr_end) = ('', -1);
  while ($hdr_end < 0) {
    my $buf = ''; my $n = sysread($c, $buf, 4096); return undef if !defined($n) || $n == 0;
    $raw .= $buf; $hdr_end = index($raw, "\\r\\n\\r\\n"); die 'Header too large' if length($raw) > 65536;
  }
  my ($hdr_text, $body) = (substr($raw, 0, $hdr_end), substr($raw, $hdr_end + 4));
  my @lines = split(/\\r\\n/, $hdr_text);
  my ($method, $target) = split(/ /, $lines[0] || '');
  return undef unless defined $method && defined $target;
  my ($path) = split(/\\?/, $target, 2);
  my %hdrs; for my $i (1 .. $#lines) { $hdrs{lc($1)} = $2 if $lines[$i] =~ /^([^:]+):\\s*(.*)$/; }
  my $cl = int($hdrs{'content-length'} || 0); die 'Body too large' if $cl > 5 * 1024 * 1024;
  while (length($body) < $cl) { my $buf = ''; my $n = sysread($c, $buf, 4096); last if !defined($n) || $n == 0; $body .= $buf; }
  $body = substr($body, 0, $cl) if length($body) > $cl;
  return { method => $method, path => $path, headers => \\%hdrs, body => $body };
}
my $server = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $PORT, Proto => 'tcp', Listen => 16, ReuseAddr => 1) or die "Cannot bind 127.0.0.1:$PORT: $!";
if (open(my $pfh, '>', "$BASE/helper.pid")) { print $pfh "$$"; close $pfh; }
my $sel = IO::Select->new($server);
while (!$stopping) {
  next unless $sel->can_read(0.3);
  my $client = $server->accept() or next;
  binmode($client); my $origin = '*';
  eval {
    local $SIG{ALRM} = sub { die 'Request timeout' }; alarm(15); my $req = read_req($client); alarm(0); return unless $req;
    $origin = $req->{headers}{origin} || '*';
    if ($req->{method} eq 'OPTIONS') { write_http($client, 204, 'No Content', $origin, undef); return; }
    if ($req->{method} eq 'GET' && $req->{path} eq '/health') { write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true, service => 'naijue-print-helper', platform => 'darwin', pid => 0 + $$, printers => list_printers() }); return; }
    if ($req->{method} eq 'POST' && $req->{path} eq '/shutdown') {
      if (($req->{headers}{'x-naijue-print'} || '') ne '1') { write_http($client, 403, 'Forbidden', $origin, { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; }
      write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true }); $stopping = 1; return;
    }
    if ($req->{method} eq 'POST' && $req->{path} eq '/print') {
      if (($req->{headers}{'x-naijue-print'} || '') ne '1') { write_http($client, 403, 'Forbidden', $origin, { ok => JSON::PP::false, error => 'FORBIDDEN' }); return; }
      my $job = decode_json($req->{body});
      my ($jfh, $json_path) = tempfile('naijue_slip_XXXXXX', SUFFIX => '.json', DIR => '/tmp', UNLINK => 0);
      binmode($jfh); print $jfh $req->{body}; close $jfh;
      my $pdf_path = "$json_path.pdf";
      eval {
        my $rc = system('/usr/bin/osascript', '-l', 'JavaScript', $JXA, $json_path, $pdf_path); die "render_pdf failed ($rc)" if $rc != 0;
        my @cmd = ('/usr/bin/lp', '-o', 'media=Custom.241x140mm', '-o', 'fit-to-page=false');
        push @cmd, ('-d', encode_utf8("$job->{printerName}")) if defined $job->{printerName} && length "$job->{printerName}";
        push @cmd, $pdf_path; my $lprc = system(@cmd); die "lp failed ($lprc)" if $lprc != 0;
      };
      my $err = $@; unlink $json_path, $pdf_path; die $err if $err;
      write_http($client, 200, 'OK', $origin, { ok => JSON::PP::true }); return;
    }
    write_http($client, 404, 'Not Found', $origin, { ok => JSON::PP::false, error => 'NOT_FOUND' });
  };
  alarm(0);
  if ($@) { my $msg = "$@"; $msg =~ s/\\s+$//; eval { write_http($client, 500, 'Internal Server Error', $origin, { ok => JSON::PP::false, error => $msg }); }; }
  close $client;
}
close $server;
exit 0;
`;

const MAC_JXA = `ObjC.import("Foundation"); ObjC.import("AppKit"); ObjC.import("PDFKit");
function run(argv) {
  var args = Array.isArray(argv) && argv[0] === "--" ? argv.slice(1) : (argv || []);
  if (args.length < 2) throw new Error("Usage: render_pdf.js <job.json> <out.pdf>");
  var raw = $.NSString.stringWithContentsOfFileEncodingError(args[0], $.NSUTF8StringEncoding, null);
  if (!raw || raw.isNil()) throw new Error("Cannot read job json");
  var job = JSON.parse(ObjC.unwrap(raw));
  var pages = Array.isArray(job.pages) ? job.pages : [];
  var offsetX = Number(job.offsetXMm || 0), offsetY = Number(job.offsetYMm || 0), ptPerMm = 72.0 / 25.4;
  var pageW = 241.0 * ptPerMm, pageH = 140.0 * ptPerMm, scale = 3, pw = Math.round(pageW * scale), ph = Math.round(pageH * scale);
  function cocoaRect(x, y, rw, rh) { return $.NSMakeRect(x, pageH - y - rh, Math.max(0, rw), Math.max(0, rh)); }
  function makeAttrs(size, bold, align, wrap) {
    var style = $.NSMutableParagraphStyle.alloc.init;
    style.setAlignment(align === "left" ? $.NSTextAlignmentLeft : (align === "right" ? $.NSTextAlignmentRight : $.NSTextAlignmentCenter));
    style.setLineBreakMode(wrap ? $.NSLineBreakByCharWrapping : $.NSLineBreakByTruncatingTail);
    var font = $.NSFont.fontWithNameSize(bold ? "STSongti-SC-Bold" : "STSongti-SC-Regular", size) || (bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size));
    var attrs = $.NSMutableDictionary.alloc.init;
    attrs.setObjectForKey(font, $.NSFontAttributeName); attrs.setObjectForKey($.NSColor.blackColor, $.NSForegroundColorAttributeName); attrs.setObjectForKey(style, $.NSParagraphStyleAttributeName);
    return attrs;
  }
  function measureH(text, width, size, bold) {
    var s = String(text || ""); if (!s) return 0;
    var box = $.NSString.stringWithString(s).boundingRectWithSizeOptionsAttributes($.NSMakeSize(Math.max(8, width), 300), $.NSStringDrawingUsesLineFragmentOrigin | $.NSStringDrawingUsesFontLeading, makeAttrs(size, bold, "left", true));
    return Math.ceil(box.size.height) + 4;
  }
  function strokeBox(x, y, rw, rh) { $.NSColor.blackColor.setStroke; var bp = $.NSBezierPath.bezierPathWithRect(cocoaRect(x, y, rw, rh)); bp.setLineWidth(0.6); bp.stroke; }
  function drawTxt(text, x, y, rw, rh, size, bold, align, wrap) {
    var s = String(text || ""); if (!s) return;
    var attrs = makeAttrs(size, bold, align, !!wrap), ns = $.NSString.stringWithString(s);
    var opts = wrap ? ($.NSStringDrawingUsesLineFragmentOrigin | $.NSStringDrawingUsesFontLeading) : $.NSStringDrawingUsesFontLeading;
    var box = ns.boundingRectWithSizeOptionsAttributes($.NSMakeSize(Math.max(4, rw), wrap ? Math.max(rh, 300) : rh + 8), opts, attrs);
    var th = Math.min(rh, Math.ceil(box.size.height)), ty = y + Math.max(0, (rh - th) / 2);
    ns.drawInRectWithAttributes(cocoaRect(x, ty, Math.max(2, rw), Math.max(2, rh - (ty - y))), attrs);
  }
  var doc = $.PDFDocument.alloc.init;
  for (var pi = 0; pi < pages.length; pi++) {
    var p = pages[pi] || {};
    var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, pw, ph, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
    rep.setSize($.NSMakeSize(pageW, pageH));
    var gctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    $.NSGraphicsContext.saveGraphicsState; $.NSGraphicsContext.setCurrentContext(gctx);
    $.NSColor.whiteColor.setFill; $.NSBezierPath.fillRect($.NSMakeRect(0, 0, pageW, pageH));
    var ox = (16.0 + offsetX) * ptPerMm, oy = (5.5 + offsetY) * ptPerMm, w = 209.0 * ptPerMm, h = 129.0 * ptPerMm;
    drawTxt(p.title || "", ox, oy, w, 22, 15, true, "center", false);
    drawTxt(p.pageLabel || "", ox, oy + 3, w, 16, 8.5, false, "right", false);
    var y = oy + 24;
    if (p.voidNotice) { strokeBox(ox, y, w, 15); drawTxt(p.voidNotice, ox + 2, y + 1, w - 4, 13, 8.5, true, "center", false); y += 17; }
    var meta = Array.isArray(p.meta) ? p.meta : [];
    for (var mi = 0; mi < meta.length; mi++) {
      var pair = meta[mi]; if (!pair || pair.length < 2) continue;
      var col = mi % 3, row = Math.floor(mi / 3), mw = (meta.length === 5 && mi === 4) ? (2 * w / 3) : (w / 3);
      drawTxt(String(pair[0]) + "：" + String(pair[1]), ox + col * (w / 3), y + row * 14, mw, 14, 9, false, "left", false);
    }
    y += 30;
    var cols = Array.isArray(p.columns) ? p.columns : [], ratios = Array.isArray(p.widthsRatio) ? p.widthsRatio : [], aligns = Array.isArray(p.alignments) ? p.alignments : [], baseRowH = 16;
    if (cols.length > 0) {
      var sizeEnd = aligns[cols.length - 1] === "right" ? Math.max(4, cols.length - 3) : Math.max(4, cols.length - 1), headH = baseRowH;
      for (var ci = 4; ci < cols.length; ci++) {
        var htxt = String(cols[ci] || "");
        if (htxt.length > 3) headH = Math.max(headH, measureH(htxt, w * Number(ratios[ci] || 0) - 2, ci < sizeEnd ? 7.5 : 8.5, true));
      }
      var cx = ox;
      for (var ci2 = 0; ci2 < cols.length; ci2++) {
        var cw2 = w * Number(ratios[ci2] || 0); strokeBox(cx, y, cw2, headH);
        drawTxt(cols[ci2], cx + 1, y + 1, cw2 - 2, headH - 2, (ci2 >= 4 && ci2 < sizeEnd) ? 7.5 : 8.5, true, "center", ci2 >= 4);
        cx += cw2;
      }
      y += headH;
      var rows = Array.isArray(p.rows) ? p.rows : [];
      for (var ri = 0; ri < rows.length; ri++) {
        var r = rows[ri] || {}, kind = String(r.kind || "row"), cells = Array.isArray(r.cells) ? r.cells : [], isTot = kind === "total", isGrp = kind === "group";
        var spanCols = isTot ? sizeEnd : (isGrp ? Math.min(4, cols.length) : 0), rowH = baseRowH;
        for (var ci3 = Math.max(1, spanCols); ci3 < cols.length; ci3++) {
          var ctxt = String(cells[ci3] || "");
          if (ctxt.length > 3) rowH = Math.max(rowH, measureH(ctxt, w * Number(ratios[ci3] || 0) - 2, (isGrp && ci3 >= 4 && ci3 < sizeEnd) ? 7.5 : 8.5, kind !== "row"));
        }
        cx = ox;
        if ((isTot || isGrp) && spanCols > 0) {
          var spanW = 0; for (var si = 0; si < spanCols; si++) spanW += w * Number(ratios[si] || 0);
          var spanLbl = isGrp ? String(cells[1] || "") : String(cells[spanCols - 1] || "");
          if (spanLbl.length > 6) rowH = Math.max(rowH, measureH(spanLbl, spanW - 4, 8.5, true));
          strokeBox(cx, y, spanW, rowH);
          drawTxt(spanLbl, cx + 2, y + 1, spanW - 4, rowH - 2, 8.5, true, isGrp ? "left" : "right", true);
          cx += spanW;
        }
        for (var ci4 = spanCols; ci4 < cols.length; ci4++) {
          var cw4 = w * Number(ratios[ci4] || 0); strokeBox(cx, y, cw4, rowH);
          var al = aligns[ci4] === "left" ? "left" : (aligns[ci4] === "right" ? "right" : "center");
          drawTxt(cells[ci4] || "", cx + 1, y + 1, cw4 - 2, rowH - 2, (isGrp && ci4 >= 4 && ci4 < sizeEnd) ? 7.5 : 8.5, kind !== "row", al, true);
          cx += cw4;
        }
        y += rowH;
      }
    }
    var settles = Array.isArray(p.settlements) ? p.settlements : [];
    if (settles.length > 0) {
      var sy = y + 5;
      if (cols.length === 0) { drawTxt("收退款明细（续页）", ox, sy, w, 14, 8.5, true, "left", false); sy += 15; }
      var sw = w * 0.58, scw = [sw * 0.10, sw * 0.24, sw * 0.40, sw * 0.26], sh = ["序号", "结算方式", "账号名称", "收款金额"], scx = ox;
      for (var shi = 0; shi < 4; shi++) { strokeBox(scx, sy, scw[shi], 14); drawTxt(sh[shi], scx + 1, sy + 1, scw[shi] - 2, 12, 8, true, "center", false); scx += scw[shi]; }
      sy += 14;
      for (var sti = 0; sti < settles.length; sti++) {
        var st = settles[sti] || {}, sv = [String(st.seq || ""), String(st.method || ""), String(st.account || ""), String(st.amount || "")], srH = 14;
        for (var smi = 1; smi < 4; smi++) if (sv[smi].length > 4) srH = Math.max(srH, measureH(sv[smi], scw[smi] - 4, 8, false));
        scx = ox;
        for (var sfi = 0; sfi < 4; sfi++) { strokeBox(scx, sy, scw[sfi], srH); drawTxt(sv[sfi], scx + 2, sy + 1, scw[sfi] - 4, srH - 2, 8, false, sfi === 2 ? "left" : (sfi === 3 ? "right" : "center"), true); scx += scw[sfi]; }
        sy += srH;
      }
    }
    var ay = y + 6, amts = Array.isArray(p.amountSummary) ? p.amountSummary : [];
    for (var ai = 0; ai < amts.length; ai++) { var aw = w * 0.40, ah = Math.max(14, measureH(amts[ai], aw, 8.5, false)); drawTxt(amts[ai], ox + w * 0.60, ay, aw, ah, 8.5, false, "right", true); ay += ah; }
    if (Array.isArray(p.transferSummary) && p.transferSummary.length >= 2) { drawTxt(p.transferSummary[0], ox, y + 5, w * 0.7, 14, 8.5, false, "left", false); drawTxt(p.transferSummary[1], ox + w * 0.7, y + 5, w * 0.3, 14, 8.5, true, "right", false); }
    var fy = oy + h - 14;
    if (p.address) drawTxt(p.address, ox, fy - 15, w, 14, 8.5, false, "left", false);
    var foot = Array.isArray(p.footer) ? p.footer : [];
    for (var fi = 0; fi < foot.length; fi++) drawTxt(foot[fi], ox + fi * (w / 3), fy, w / 3, 14, 8.5, false, "left", false);
    $.NSGraphicsContext.restoreGraphicsState;
    var img = $.NSImage.alloc.initWithSize($.NSMakeSize(pageW, pageH)); img.addRepresentation(rep);
    var pdfPage = $.PDFPage.alloc.initWithImage(img);
    pdfPage.setBoundsForBox($.NSMakeRect(0, 0, pageW, pageH), $.kPDFDisplayBoxMediaBox);
    doc.insertPageAtIndex(pdfPage, pi);
  }
  var outData = doc.dataRepresentation;
  if (!outData || !outData.writeToFileAtomically(args[1], true)) throw new Error("Failed to write PDF");
}
`;

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function buildLocalPrintHelperScript(platform: 'windows' | 'macos'): { readonly filename: string; readonly content: string } {
  if (platform === 'windows') {
    const b64 = toBase64Utf8('\uFEFF' + WINDOWS_PS1);
    const content = [
      '@echo off',
      'chcp 65001 >nul',
      'set "NAIJUE_BAT_SRC=%~f0"',
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';New-Item -ItemType Directory -Force -Path $dir|Out-Null;$up=$false;try{$t=[System.Net.Sockets.TcpClient]::new(\'127.0.0.1\',19877);$t.Close();$up=$true}catch{};if($up){$h=$null;try{$h=Invoke-RestMethod -Uri \'http://127.0.0.1:19877/health\' -TimeoutSec 20}catch{exit 1};if($h.service -ne \'naijue-print-helper\'){exit 1};try{Invoke-RestMethod -Method Post -Uri \'http://127.0.0.1:19877/shutdown\' -Headers @{\'X-Naijue-Print\'=\'1\'} -TimeoutSec 20|Out-Null}catch{exit 1}};exit 0" || (echo 19877 端口正忙或被其他程序占用，请等待当前打印完成或关闭占用程序后重试 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$pf=Join-Path $dir \'helper.pid\';$busy=$false;for($w=0;$w -lt 15;$w++){$busy=$false;try{$c=[System.Net.Sockets.TcpClient]::new(\'127.0.0.1\',19877);$c.Close();$busy=$true}catch{};if(-not $busy){break};Start-Sleep -Milliseconds 200};if($busy){exit 1};if(Test-Path -LiteralPath $pf){Remove-Item -LiteralPath $pf -Force -ErrorAction SilentlyContinue};exit 0" || (echo 旧版小助手尚未退出或 19877 端口被占用，请稍后重试 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$lines=Get-Content -LiteralPath $env:NAIJUE_BAT_SRC;$i=[Array]::IndexOf($lines,\'::NAIJUE_B64_START::\');if($i -lt 0){exit 1};$b64=($lines[($i+1)..($lines.Length-1)] -join \'\');$ps1=Join-Path $dir \'print-helper.ps1\';[IO.File]::WriteAllBytes($ps1,[Convert]::FromBase64String($b64));$vbs=Join-Path ([Environment]::GetFolderPath(\'Startup\')) \'NaijuePrintHelper.vbs\';$q=[char]34;$cmd=\'powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \'+$q+$q+$ps1.Replace($q,$q+$q)+$q+$q;[IO.File]::WriteAllText($vbs,\'CreateObject(\'+$q+\'Wscript.Shell\'+$q+\').Run \'+$q+$cmd+$q+\', 0, False\',[Text.Encoding]::Unicode);Start-Process wscript.exe -ArgumentList ($q+$vbs+$q);exit 0" || (echo 写入或启动本机打印小助手失败 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';$pf=Join-Path $dir \'helper.pid\';$ok=$false;for($t=0;$t -lt 15;$t++){Start-Sleep -Milliseconds 300;try{if(-not (Test-Path -LiteralPath $pf)){continue};$want=[int](Get-Content -LiteralPath $pf -ErrorAction Stop|Select-Object -First 1);$r=Invoke-RestMethod -Uri \'http://127.0.0.1:19877/health\' -TimeoutSec 1;if($r.ok -and $r.service -eq \'naijue-print-helper\' -and [int]$r.pid -eq $want){$ok=$true;break}}catch{}};if(-not $ok){exit 1};exit 0" || (echo 新版本机打印小助手未能监听 19877 端口 & pause & exit /b 1)',
      'echo 奈爵本机打印小助手已安装并启动（开机自动在后台运行），现在回到网页点击「重新检测」即可。',
      'pause',
      'exit /b 0',
      '::NAIJUE_B64_START::',
      ...(b64.match(/.{1,76}/g) ?? []),
    ].join('\r\n') + '\r\n';
    return { filename: '奈爵本机打印小助手-Windows一键安装.bat', content };
  }
  const perlB64 = toBase64Utf8(MAC_PERL);
  const jxaB64 = toBase64Utf8(MAC_JXA);
  const content = `#!/usr/bin/env bash
set -euo pipefail
DIR="$HOME/Library/Application Support/NaijuePrintHelper"
PLIST="$HOME/Library/LaunchAgents/com.naijue.print-helper.plist"
if /usr/bin/perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(PeerAddr=>"127.0.0.1",PeerPort=>19877,Proto=>"tcp",Timeout=>0.2)?0:1)'; then
  CUR_BODY="$(/usr/bin/curl -fsS --max-time 20 http://127.0.0.1:19877/health 2>/dev/null || true)"
  if [ -z "$CUR_BODY" ] || ! /usr/bin/perl -MJSON::PP -e 'my $d=eval{decode_json($ARGV[0])}; exit(($d && $d->{ok} && ($d->{service}//"") eq "naijue-print-helper")?0:1)' "$CUR_BODY"; then
    echo "19877 端口正忙或已被其他程序占用，请等待当前打印完成或关闭占用程序后重试。" >&2
    exit 1
  fi
  if ! /usr/bin/curl -fsS -X POST -H 'X-Naijue-Print: 1' --max-time 20 http://127.0.0.1:19877/shutdown >/dev/null 2>&1; then
    echo "旧版打印小助手尚未响应退出，请等待当前打印完成后重试。" >&2
    exit 1
  fi
fi
BUSY=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if /usr/bin/perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(PeerAddr=>"127.0.0.1",PeerPort=>19877,Proto=>"tcp",Timeout=>0.2)?0:1)'; then
    BUSY=1; sleep 0.2
  else
    BUSY=0; break
  fi
done
if [ "$BUSY" -eq 1 ]; then
  echo "旧版小助手尚未退出或 19877 端口被占用，请稍后重试。" >&2
  exit 1
fi
UID_VAL="$(id -u)"
launchctl bootout "gui/$UID_VAL/com.naijue.print-helper" 2>/dev/null || launchctl bootout "gui/$UID_VAL" "$PLIST" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
rm -f "$DIR/helper.pid"
printf '%s' '${perlB64}' | /usr/bin/base64 -d > "$DIR/server.pl"
printf '%s' '${jxaB64}' | /usr/bin/base64 -d > "$DIR/render_pdf.js"
/usr/bin/perl -e '
my ($srv, $out) = @ARGV;
for ($srv) { s/&/&amp;/g; s/</&lt;/g; s/>/&gt;/g; s/"/&quot;/g; }
open my $fh, ">", $out or die $!;
print $fh qq{<?xml version="1.0" encoding="UTF-8"?>\\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\\n<plist version="1.0"><dict><key>Label</key><string>com.naijue.print-helper</string><key>ProgramArguments</key><array><string>/usr/bin/perl</string><string>$srv</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ExitTimeOut</key><integer>30</integer></dict></plist>\\n};
close $fh or die $!;
' "$DIR/server.pl" "$PLIST"
/usr/bin/plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "gui/$UID_VAL" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
OK=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if [ -s "$DIR/helper.pid" ]; then
    WANT_PID="$(cat "$DIR/helper.pid")"
    BODY="$(/usr/bin/curl -fsS --max-time 1 http://127.0.0.1:19877/health 2>/dev/null || true)"
    if [ -n "$BODY" ] && /usr/bin/perl -MJSON::PP -e 'my $d=eval{decode_json($ARGV[0])}; exit(($d && $d->{ok} && ($d->{service}//"") eq "naijue-print-helper" && int($d->{pid}//0)==int($ARGV[1]))?0:1)' "$BODY" "$WANT_PID"; then
      OK=1
      break
    fi
  fi
  sleep 0.3
done
if [ "$OK" -ne 1 ]; then
  echo "本机打印小助手未能监听 19877 端口，请检查系统权限后重试。" >&2
  exit 1
fi
echo "奈爵本机打印小助手已启动并设置开机自启，请回到浏览器点击「重新检测」。"
`;
  return { filename: 'naijue-print-helper-mac.sh', content };
}
export const MAC_HELPER_INSTALL_COMMAND = 'bash ~/Downloads/naijue-print-helper-mac.sh';

export function downloadLocalPrintHelper(platform: 'windows' | 'macos'): void {
  const { filename, content } = buildLocalPrintHelperScript(platform);
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
