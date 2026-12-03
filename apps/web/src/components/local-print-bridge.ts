import type { SlipPrintConfig, SlipPrintDocument, SlipRenderedPage } from './slip-print.ts';
import { resolveSlipTitle, slipVoidNotice } from './slip-print.ts';

export const LOCAL_PRINT_BRIDGE_URL = 'http://127.0.0.1:19877';

export interface LocalPrinterInfo {
  readonly name: string;
  readonly isDefault: boolean;
}

export interface LocalPrintBridgeStatus {
  readonly connected: boolean;
  readonly platform?: string;
  readonly printers: readonly LocalPrinterInfo[];
}

export interface LocalPrintBridgePagePayload {
  readonly title: string;
  readonly voidNotice: string;
  readonly pageLabel: string;
  readonly isGoodsPage: boolean;
  readonly meta: readonly (readonly [string, string])[];
  readonly columns: readonly string[];
  readonly alignments: readonly ('left' | 'center' | 'right')[];
  readonly widthsRatio: readonly number[];
  readonly rows: readonly { readonly kind: 'group' | 'row' | 'total'; readonly cells: readonly string[] }[];
  readonly settlements: readonly { readonly seq: string; readonly method: string; readonly account: string; readonly amount: string }[];
  readonly amountSummary: readonly string[];
  readonly transferSummary: readonly [string, string] | null;
  readonly address: string;
  readonly footer: readonly string[];
}

export interface LocalPrintBridgeRequest {
  readonly printerName: string;
  readonly jobTitle: string;
  readonly offsetXMm: number;
  readonly offsetYMm: number;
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
    const data = await response.json() as { ok?: boolean; platform?: string; printers?: unknown };
    if (!data?.ok || !Array.isArray(data.printers)) return { connected: false, printers: [] };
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
  const title = resolveSlipTitle(slip, config);
  const voidNotice = slipVoidNotice(slip) ?? '';
  const showPrice = slip.kind === 'sales' && !config.hideSalesPrice;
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
      const subtotalLabel = page.totalPages > 1
        ? (page.isLastGoodsPage
          ? (slip.kind === 'sales'
            ? `本页小计（整单总计 ${slip.totalQuantity} 件${showPrice && slip.sales ? ` / ¥${slip.sales.grossAmountText}` : ''}）`
            : `本页小计（整单总计 ${slip.totalQuantity} 件）`)
          : '本页小计')
        : '合 计';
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
      address: slip.kind === 'sales' && config.showAddress ? config.addressText.trim() : '',
      footer: slip.kind === 'sales' && slip.sales
        ? [`制单人：${slip.makerName}`, `打印人：${slip.sales.printerUserName}`, '签收人：________________']
        : [`制单人：${slip.makerName}`, `审核人：${slip.transfer?.auditorName ?? '—'}`, '签收人：________________'],
    };
  });

  return {
    printerName,
    jobTitle: `${slip.number}-${title}`,
    offsetXMm: config.offsetXMm,
    offsetYMm: config.offsetYMm,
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
    $ox=(12.5+[double]$job.offsetXMm)*$mmToUnit; $oy=(4.0+[double]$job.offsetYMm)*$mmToUnit
    $w=216.0*$mmToUnit; $h=133.0*$mmToUnit; $pen=[System.Drawing.Pen]::new([System.Drawing.Color]::Black,0.8)
    $brush=[System.Drawing.Brushes]::Black
    $fTitle=[System.Drawing.Font]::new('SimSun',15,[System.Drawing.FontStyle]::Bold)
    $fMeta=[System.Drawing.Font]::new('SimSun',9,[System.Drawing.FontStyle]::Regular)
    $fHead=[System.Drawing.Font]::new('SimSun',8.5,[System.Drawing.FontStyle]::Bold)
    $fSizeHead=[System.Drawing.Font]::new('SimSun',7.5,[System.Drawing.FontStyle]::Bold)
    $fCell=[System.Drawing.Font]::new('SimSun',8.5,[System.Drawing.FontStyle]::Regular)
    $sfC=[System.Drawing.StringFormat]::new(); $sfC.Alignment='Center'; $sfC.LineAlignment='Center'; $sfC.Trimming='EllipsisCharacter'; $sfC.FormatFlags='NoWrap'
    $sfL=[System.Drawing.StringFormat]::new(); $sfL.Alignment='Near'; $sfL.LineAlignment='Center'; $sfL.Trimming='EllipsisCharacter'; $sfL.FormatFlags='NoWrap'
    $sfR=[System.Drawing.StringFormat]::new(); $sfR.Alignment='Far'; $sfR.LineAlignment='Center'; $sfR.Trimming='EllipsisCharacter'; $sfR.FormatFlags='NoWrap'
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
        for($c=3;$c -lt $cols.Count;$c++){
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
          $g.DrawRectangle($pen,$cx,$y,$spanW,$rowH)
          $spanTxt=if($isGrp){[string]$cells[1]}else{[string]$cells[$spanCols-1]}
          $spanSf=if($isGrp){$sfL}else{$sfR}
          $g.DrawString($spanTxt,$font,$brush,[System.Drawing.RectangleF]::new($cx+2,$y,$spanW-4,$rowH),$spanSf)
          $cx+=$spanW
        }
        for($c=$spanCols;$c -lt $cols.Count;$c++){
          $cw=$w*[double]$ratios[$c]; $rect=[System.Drawing.RectangleF]::new($cx+1,$y,$cw-2,$rowH)
          $g.DrawRectangle($pen,$cx,$y,$cw,$rowH)
          $al=$p.alignments[$c]
          $cf=if($isGrp -and $c -ge 4 -and $c -lt $sizeEnd){$fSizeHead}else{$font}
          $sf=if($c -ge 3 -or $c -eq 0){if($al -eq 'right'){$sfRW}else{$sfCW}}elseif($al -eq 'left'){$sfL}elseif($al -eq 'right'){$sfR}else{$sfC}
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
        if($sv[3].Length -gt 8){$sz=$g.MeasureString($sv[3],$fCell,[int]([math]::Max(10.0,$scw[3]-4))); if(($sz.Height+4) -gt $srH){$srH=[math]::Ceiling($sz.Height+4)}}
        $cx=$ox; for($c=0;$c -lt 4;$c++){$g.DrawRectangle($pen,$cx,$sy,$scw[$c],$srH); $sf=if($c -eq 2){$sfL}elseif($c -eq 3){$sfRW}else{$sfCW}; $g.DrawString($sv[$c],$fCell,$brush,[System.Drawing.RectangleF]::new($cx+2,$sy,$scw[$c]-4,$srH),$sf); $cx+=$scw[$c]}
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
    $fy=$oy+$h-18
    if($p.address){$g.DrawString([string]$p.address,$fMeta,$brush,[System.Drawing.RectangleF]::new($ox,$fy-18,$w,16),$sfL)}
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
      Write-Http $stream 200 'OK' $origin @{ok=$true;platform='win32';printers=$list}; continue
    }
    if($req.method -eq 'POST' -and $req.path -eq '/print'){
      $job=$req.body|ConvertFrom-Json; Print-SlipJob $job
      Write-Http $stream 200 'OK' $origin @{ok=$true}; continue
    }
    Write-Http $stream 404 'Not Found' $origin @{ok=$false;error='NOT_FOUND'}
  }catch{if($null -ne $stream){try{Write-Http $stream 500 'Internal Server Error' $origin @{ok=$false;error=$_.Exception.Message}}catch{}}}
  finally{$client.Close()}
}`;

const MAC_PY = `import http.server, json, os, subprocess, tempfile, urllib.parse
PORT = 19877
BASE = os.path.expanduser('~/Library/Application Support/NaijuePrintHelper')
SWIFT_BIN = os.path.join(BASE, 'render_pdf')

def list_printers():
    default_name = ''
    try:
        out = subprocess.check_output(['lpstat', '-d'], text=True, stderr=subprocess.DEVNULL)
        if ':' in out:
            default_name = out.split(':', 1)[1].strip()
    except Exception:
        pass
    printers = []
    try:
        out = subprocess.check_output(['lpstat', '-a'], text=True, stderr=subprocess.DEVNULL)
        for line in out.splitlines():
            name = line.split()[0].strip() if line.strip() else ''
            if name:
                printers.append({'name': name, 'isDefault': name == default_name})
    except Exception:
        pass
    return printers

class Handler(http.server.BaseHTTPRequestHandler):
    def cors(self):
        origin = self.headers.get('Origin') or '*'
        self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Naijue-Print')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code); self.cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path == '/health':
            self.send_json(200, {'ok': True, 'platform': 'darwin', 'printers': list_printers()})
        else:
            self.send_json(404, {'ok': False})
    def do_POST(self):
        if self.path != '/print':
            self.send_json(404, {'ok': False}); return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            job = json.loads(self.rfile.read(length).decode('utf-8'))
            with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as jf:
                json.dump(job, jf, ensure_ascii=False); json_path = jf.name
            pdf_path = json_path + '.pdf'
            subprocess.check_call([SWIFT_BIN, json_path, pdf_path])
            cmd = ['lp', '-o', 'media=Custom.241x140mm', '-o', 'fit-to-page=false']
            if job.get('printerName'):
                cmd += ['-d', str(job['printerName'])]
            cmd.append(pdf_path)
            subprocess.check_call(cmd)
            os.unlink(json_path); os.unlink(pdf_path)
            self.send_json(200, {'ok': True})
        except Exception as e:
            self.send_json(500, {'ok': False, 'error': str(e)})
    def log_message(self, *args): pass

if __name__ == '__main__':
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
`;

const MAC_SWIFT = `import Foundation
import CoreGraphics
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else { exit(2) }
let data = try Data(contentsOf: URL(fileURLWithPath: args[1]))
let job = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let pages = job["pages"] as? [[String: Any]] ?? []
let offsetX = (job["offsetXMm"] as? Double) ?? 0
let offsetY = (job["offsetYMm"] as? Double) ?? 0
let ptPerMm: CGFloat = 72.0 / 25.4
var mediaBox = CGRect(x: 0, y: 0, width: 241.0 * ptPerMm, height: 140.0 * ptPerMm)
guard let ctx = CGContext(URL(fileURLWithPath: args[2]) as CFURL, mediaBox: &mediaBox, nil) else { exit(1) }

func drawText(_ text: String, in rect: CGRect, size: CGFloat, bold: Bool, align: NSTextAlignment, wrap: Bool = false) {
    let style = NSMutableParagraphStyle(); style.alignment = align; style.lineBreakMode = wrap ? .byCharWrapping : .byTruncatingTail
    let font = NSFont(name: bold ? "STSongti-SC-Bold" : "STSongti-SC-Regular", size: size) ?? NSFont.systemFont(ofSize: size, weight: bold ? .bold : .regular)
    let attr: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.black, .paragraphStyle: style]
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    (text as NSString).draw(in: rect, withAttributes: attr)
    NSGraphicsContext.restoreGraphicsState()
}

func measureHeight(_ text: String, width: CGFloat, size: CGFloat, bold: Bool) -> CGFloat {
    let style = NSMutableParagraphStyle(); style.lineBreakMode = .byCharWrapping
    let font = NSFont(name: bold ? "STSongti-SC-Bold" : "STSongti-SC-Regular", size: size) ?? NSFont.systemFont(ofSize: size, weight: bold ? .bold : .regular)
    let box = (text as NSString).boundingRect(with: CGSize(width: max(8, width), height: 200), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font, .paragraphStyle: style])
    return ceil(box.height) + 4
}

for p in pages {
    ctx.beginPDFPage(nil)
    ctx.translateBy(x: 0, y: mediaBox.height); ctx.scaleBy(x: 1, y: -1)
    let ox = (12.5 + CGFloat(offsetX)) * ptPerMm, oy = (4.0 + CGFloat(offsetY)) * ptPerMm
    let w = 216.0 * ptPerMm, h = 133.0 * ptPerMm
    drawText(p["title"] as? String ?? "", in: CGRect(x: ox, y: oy, width: w, height: 22), size: 15, bold: true, align: .center)
    drawText(p["pageLabel"] as? String ?? "", in: CGRect(x: ox, y: oy + 3, width: w, height: 16), size: 8.5, bold: false, align: .right)
    var y = oy + 24
    ctx.setStrokeColor(CGColor(gray: 0, alpha: 1)); ctx.setLineWidth(0.6)
    if let vn = p["voidNotice"] as? String, !vn.isEmpty {
        ctx.stroke(CGRect(x: ox, y: y, width: w, height: 15))
        drawText(vn, in: CGRect(x: ox + 2, y: y + 1, width: w - 4, height: 14), size: 8.5, bold: true, align: .center)
        y += 17
    }
    let meta = p["meta"] as? [[String]] ?? []
    for (i, pair) in meta.enumerated() where pair.count >= 2 {
        let col = CGFloat(i % 3), row = CGFloat(i / 3)
        let mw = (meta.count == 5 && i == 4) ? (2 * w / 3) : (w / 3)
        drawText("\\(pair[0])：\\(pair[1])", in: CGRect(x: ox + col * (w / 3), y: y + row * 14, width: mw, height: 14), size: 9, bold: false, align: .left)
    }
    y += 30
    let cols = p["columns"] as? [String] ?? []
    let ratios = p["widthsRatio"] as? [Double] ?? []
    let aligns = p["alignments"] as? [String] ?? []
    let baseRowH: CGFloat = 16
    var cx = ox
    if !cols.isEmpty {
        let sizeEnd = aligns.last == "right" ? max(4, cols.count - 3) : max(4, cols.count - 1)
        var headH = baseRowH
        for i in 4..<cols.count where cols[i].count > 3 {
            let cw = w * CGFloat(ratios[i]) - 2
            headH = max(headH, measureHeight(cols[i], width: cw, size: i < sizeEnd ? 7.5 : 8.5, bold: true))
        }
        for (i, c) in cols.enumerated() {
            let cw = w * CGFloat(ratios[i])
            ctx.stroke(CGRect(x: cx, y: y, width: cw, height: headH))
            let fsz: CGFloat = (i >= 4 && i < sizeEnd) ? 7.5 : 8.5
            drawText(c, in: CGRect(x: cx + 1, y: y + 1, width: cw - 2, height: headH - 2), size: fsz, bold: true, align: .center, wrap: i >= 4)
            cx += cw
        }
        y += headH
        for r in (p["rows"] as? [[String: Any]] ?? []) {
            let kind = r["kind"] as? String ?? "row"
            let cells = r["cells"] as? [String] ?? []
            let isTot = kind == "total"
            let isGrp = kind == "group"
            let spanCols = isTot ? sizeEnd : (isGrp ? min(4, cols.count) : 0)
            var rowH = baseRowH
            for i in max(3, spanCols)..<cols.count where i < cells.count && cells[i].count > 3 {
                let cw = w * CGFloat(ratios[i]) - 2
                let fsz: CGFloat = (isGrp && i >= 4 && i < sizeEnd) ? 7.5 : 8.5
                rowH = max(rowH, measureHeight(cells[i], width: cw, size: fsz, bold: kind != "row"))
            }
            cx = ox
            if (isTot || isGrp) && spanCols > 0 {
                let spanW = ratios[0..<spanCols].reduce(0.0, +) * Double(w)
                ctx.stroke(CGRect(x: cx, y: y, width: CGFloat(spanW), height: rowH))
                let label = isGrp ? (1 < cells.count ? cells[1] : "") : ((spanCols - 1) < cells.count ? cells[spanCols - 1] : "")
                drawText(label, in: CGRect(x: cx + 2, y: y + 2, width: CGFloat(spanW) - 4, height: rowH - 2), size: 8.5, bold: true, align: isGrp ? .left : .right)
                cx += CGFloat(spanW)
            }
            for i in spanCols..<cols.count {
                let cw = w * CGFloat(ratios[i])
                ctx.stroke(CGRect(x: cx, y: y, width: cw, height: rowH))
                let a: NSTextAlignment = aligns[i] == "left" ? .left : (aligns[i] == "right" ? .right : .center)
                let fsz: CGFloat = (isGrp && i >= 4 && i < sizeEnd) ? 7.5 : 8.5
                drawText(i < cells.count ? cells[i] : "", in: CGRect(x: cx + 1, y: y + 1, width: cw - 2, height: rowH - 2), size: fsz, bold: kind != "row", align: a, wrap: i == 0 || i >= 3)
                cx += cw
            }
            y += rowH
        }
    }
    if let settles = p["settlements"] as? [[String: Any]], !settles.isEmpty {
        var sy = y + 5
        if cols.isEmpty { drawText("收退款明细（续页）", in: CGRect(x: ox, y: sy, width: w, height: 14), size: 8.5, bold: true, align: .left); sy += 15 }
        let sw = w * 0.58; let scw: [CGFloat] = [sw * 0.10, sw * 0.24, sw * 0.40, sw * 0.26]; let sh = ["序号", "结算方式", "账号名称", "收款金额"]
        cx = ox; for i in 0..<4 { ctx.stroke(CGRect(x: cx, y: sy, width: scw[i], height: 14)); drawText(sh[i], in: CGRect(x: cx + 1, y: sy + 1, width: scw[i] - 2, height: 13), size: 8, bold: true, align: .center); cx += scw[i] }
        sy += 14
        for st in settles {
            let sv = [st["seq"] as? String ?? "", st["method"] as? String ?? "", st["account"] as? String ?? "", st["amount"] as? String ?? ""]
            let srH = max(14, sv[3].count > 8 ? measureHeight(sv[3], width: scw[3] - 4, size: 8, bold: false) : 14)
            cx = ox; for i in 0..<4 { ctx.stroke(CGRect(x: cx, y: sy, width: scw[i], height: srH)); drawText(sv[i], in: CGRect(x: cx + 2, y: sy + 1, width: scw[i] - 4, height: srH - 2), size: 8, bold: false, align: i == 2 ? .left : (i == 3 ? .right : .center), wrap: i == 0 || i == 3); cx += scw[i] }
            sy += srH
        }
    }
    var ay = y + 6
    for line in (p["amountSummary"] as? [String] ?? []) {
        let aw = w * 0.40
        let ah = max(14, measureHeight(line, width: aw, size: 8.5, bold: false))
        drawText(line, in: CGRect(x: ox + w * 0.60, y: ay, width: aw, height: ah), size: 8.5, bold: false, align: .right, wrap: true)
        ay += ah
    }
    if let ts = p["transferSummary"] as? [String], ts.count >= 2 {
        drawText(ts[0], in: CGRect(x: ox, y: y + 5, width: w * 0.7, height: 14), size: 8.5, bold: false, align: .left)
        drawText(ts[1], in: CGRect(x: ox + w * 0.7, y: y + 5, width: w * 0.3, height: 14), size: 8.5, bold: true, align: .right)
    }
    let fy = oy + h - 16
    if let addr = p["address"] as? String, !addr.isEmpty {
        drawText(addr, in: CGRect(x: ox, y: fy - 16, width: w, height: 14), size: 8.5, bold: false, align: .left)
    }
    let foot = p["footer"] as? [String] ?? []
    for (i, f) in foot.enumerated() {
        drawText(f, in: CGRect(x: ox + CGFloat(i) * (w / 3), y: fy, width: w / 3, height: 14), size: 8.5, bold: false, align: .left)
    }
    ctx.endPDFPage()
}
ctx.closePDF()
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
      'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijuePrintHelper\';New-Item -ItemType Directory -Force -Path $dir|Out-Null;$lines=Get-Content -LiteralPath $env:NAIJUE_BAT_SRC;$i=[Array]::IndexOf($lines,\'::NAIJUE_B64_START::\');if($i -lt 0){exit 1};$b64=($lines[($i+1)..($lines.Length-1)] -join \'\');$ps1=Join-Path $dir \'print-helper.ps1\';[IO.File]::WriteAllBytes($ps1,[Convert]::FromBase64String($b64));$vbs=Join-Path ([Environment]::GetFolderPath(\'Startup\')) \'NaijuePrintHelper.vbs\';$q=[char]34;$cmd=\'powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \'+$q+$q+$ps1.Replace($q,$q+$q)+$q+$q;[IO.File]::WriteAllText($vbs,\'CreateObject(\'+$q+\'Wscript.Shell\'+$q+\').Run \'+$q+$cmd+$q+\', 0, False\',[Text.Encoding]::Unicode);Start-Process wscript.exe -ArgumentList ($q+$vbs+$q)" || (echo 写入或启动本机打印小助手失败 & pause & exit /b 1)',
      'powershell -NoProfile -Command "$ok=$false;for($t=0;$t -lt 12;$t++){Start-Sleep -Milliseconds 300;try{$r=Invoke-RestMethod -Uri \'http://127.0.0.1:19877/health\' -TimeoutSec 1;if($r.ok){$ok=$true;break}}catch{}};if(-not $ok){exit 1}" || (echo 本机打印小助手未能监听 19877 端口 & pause & exit /b 1)',
      'echo 奈爵本机打印小助手已安装并启动（开机自动在后台运行），现在回到网页点击「重新检测」即可。',
      'pause',
      'exit /b 0',
      '::NAIJUE_B64_START::',
      ...(b64.match(/.{1,76}/g) ?? []),
    ].join('\r\n') + '\r\n';
    return { filename: '奈爵本机打印小助手-Windows一键安装.bat', content };
  }
  const pyB64 = toBase64Utf8(MAC_PY);
  const swiftB64 = toBase64Utf8(MAC_SWIFT);
  const content = `#!/usr/bin/env bash
set -euo pipefail
DIR="$HOME/Library/Application Support/NaijuePrintHelper"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
printf '%s' '${pyB64}' | base64 -d > "$DIR/server.py"
printf '%s' '${swiftB64}' | base64 -d > "$DIR/render_pdf.swift"
swiftc -O "$DIR/render_pdf.swift" -o "$DIR/render_pdf"
PLIST="$HOME/Library/LaunchAgents/com.naijue.print-helper.plist"
python3 -c 'import plistlib,sys; p={"Label":"com.naijue.print-helper","ProgramArguments":["/usr/bin/python3",sys.argv[1]],"RunAtLoad":True,"KeepAlive":True}; open(sys.argv[2],"wb").write(plistlib.dumps(p))' "$DIR/server.py" "$PLIST"
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load -w "$PLIST"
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
