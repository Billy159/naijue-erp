import type { ReplenishmentLineDto, ReplenishmentOrderDetailDto } from '../../../../packages/application/src/replenishment-contracts.ts';
export interface ReplenishmentMatrixRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly colorLabel: string; readonly qtyBySize: Readonly<Record<string, number>>; readonly qtyDisplayBySize: Readonly<Record<string, string>>; readonly skusBySize: Readonly<Record<string, readonly string[]>>; readonly totalQuantity: number }
export interface ReplenishmentMatrixGroup { readonly groupKey: 'tops' | 'numeric' | 'other'; readonly label: string; readonly sizes: readonly string[]; readonly rows: readonly ReplenishmentMatrixRow[] }
const ALPHA: Readonly<Record<string, number>> = { XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6, '2XL': 7, XXL: 7, '3XL': 8, XXXL: 8, '4XL': 9, '5XL': 10, '6XL': 11 };
const classify = (s: string): 'tops' | 'numeric' | 'other' => /^\d{3}\//.test(s.trim()) || /^(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)$/i.test(s.trim()) ? 'tops' : /^\d{2}$/.test(s.trim()) && parseInt(s, 10) >= 24 && parseInt(s, 10) <= 48 ? 'numeric' : 'other';
const cmpSize = (a: string, b: string) => a === '无尺码' ? 1 : b === '无尺码' ? -1 : (() => { const na = /^(\d+)/.exec(a.trim()), nb = /^(\d+)/.exec(b.trim()); if (na && nb) { const d = parseInt(na[1]!, 10) - parseInt(nb[1]!, 10); if (d !== 0) return d; } const ra = ALPHA[a.trim().toUpperCase()] ?? 99, rb = ALPHA[b.trim().toUpperCase()] ?? 99; return ra !== rb ? ra - rb : a.localeCompare(b, 'zh-CN'); })();
export function buildReplenishmentMatrixGroups(lines: readonly ReplenishmentLineDto[]): readonly ReplenishmentMatrixGroup[] {
  const labels = { tops: '常规尺码', numeric: '数字尺码', other: '其他尺码' } as const;
  const buckets = new Map<'tops' | 'numeric' | 'other', { sizes: Set<string>; rows: Map<string, { productId: string; productCode: string; productName: string; colorName: string; fitName: string | null; colorLabel: string; qtyBySize: Record<string, number>; qtyDisplayBySize: Record<string, string>; qtyBySku: Record<string, number>; skusBySize: Record<string, string[]>; totalQuantity: number }> }>();
  for (const l of lines) {
    const gk = classify(l.sizeName); if (!buckets.has(gk)) buckets.set(gk, { sizes: new Set(), rows: new Map() });
    const b = buckets.get(gk)!; b.sizes.add(l.sizeName);
    const sf = l.fitName ? l.fitName.split('（')[0]!.trim() : '', colorLabel = sf && sf !== '均码' && sf !== '标准' ? `${l.colorName}/${sf}` : l.colorName, rk = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
    if (!b.rows.has(rk)) b.rows.set(rk, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, colorLabel, qtyBySize: Object.create(null) as Record<string, number>, qtyDisplayBySize: Object.create(null) as Record<string, string>, qtyBySku: Object.create(null) as Record<string, number>, skusBySize: Object.create(null) as Record<string, string[]>, totalQuantity: 0 });
    const row = b.rows.get(rk)!;
    row.qtyBySize[l.sizeName] = (row.qtyBySize[l.sizeName] ?? 0) + l.quantity;
    row.qtyBySku[l.skuId] = (row.qtyBySku[l.skuId] ?? 0) + l.quantity;
    const sl = row.skusBySize[l.sizeName] ?? (row.skusBySize[l.sizeName] = []);
    if (!sl.includes(l.skuId)) sl.push(l.skuId);
    row.qtyDisplayBySize[l.sizeName] = sl.length > 1 ? sl.map(id => String(row.qtyBySku[id] ?? 0)).join('+') : String(row.qtyBySize[l.sizeName]);
    row.totalQuantity += l.quantity;
  }
  return (['tops', 'numeric', 'other'] as const).flatMap(gk => { const b = buckets.get(gk); return b && b.rows.size ? [{ groupKey: gk, label: labels[gk], sizes: [...b.sizes].sort(cmpSize), rows: [...b.rows.values()] }] : []; });
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const formatBeijingTime = (iso: string | null) => { if (!iso) return '—'; const d = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)}`; };
export function buildReplenishmentA4PrintHtml(order: ReplenishmentOrderDetailDto): string {
  const MAX_BAND_SIZES = 7;
  const groups = buildReplenishmentMatrixGroups(order.lines);
  let tableHtml = `<table><tbody><tr><td style="padding:20px;color:#4b5563;">（本单无具体款号明细，请看下方备注需求）</td></tr></tbody></table>`;
  if (groups.length) {
    const tables: string[] = [];
    for (const g of groups) {
      const bandCount = Math.max(1, Math.ceil(g.sizes.length / MAX_BAND_SIZES));
      for (let bi = 0; bi < bandCount; bi++) {
        const bandSizes = g.sizes.slice(bi * MAX_BAND_SIZES, (bi + 1) * MAX_BAND_SIZES);
        const bandRows = bandCount === 1 ? g.rows : g.rows.filter(r => bandSizes.some(s => (r.qtyBySize[s] ?? 0) > 0));
        if (!bandRows.length) continue;
        let seq = 1;
        const rowsHtml = bandRows.map(r => {
          const rowQty = bandSizes.reduce((acc, s) => acc + (r.qtyBySize[s] ?? 0), 0);
          return `<tr><td>${seq++}</td><td>${esc(r.productName)}</td><td style="font-family:monospace;font-weight:700;">${esc(r.productCode)}</td><td>${esc(r.colorLabel)}</td>${bandSizes.map(s => `<td style="font-weight:${r.qtyBySize[s] ? 700 : 400};">${r.qtyDisplayBySize[s] ? esc(r.qtyDisplayBySize[s]!) : ''}</td>`).join('')}<td style="font-weight:700;">${rowQty}</td></tr>`;
        }).join('');
        const bandSum = bandRows.reduce((acc, r) => acc + bandSizes.reduce((sAcc, s) => sAcc + (r.qtyBySize[s] ?? 0), 0), 0);
        const cap = groups.length > 1 || bandCount > 1 ? `<div style="font-size:11px;font-weight:700;margin:${tables.length ? '8px' : '0'} 0 4px;color:#111827;">${esc(g.label)}${bandCount > 1 ? `（第 ${bi + 1}/${bandCount} 组尺码）` : ''}</div>` : '';
        tables.push(`${cap}<table><thead><tr><th style="width:28px;">序</th><th>存货名称</th><th style="width:94px;">款号</th><th style="width:66px;">颜色</th>${bandSizes.map(s => `<th style="width:44px;">${esc(s)}</th>`).join('')}<th style="width:46px;">数量</th></tr></thead><tbody>${rowsHtml}<tr style="font-weight:700;"><td colspan="${4 + bandSizes.length}" style="text-align:right;padding-right:8px;">${groups.length === 1 && bandCount === 1 ? '合 计' : '本组小计'}</td><td>${bandSum}</td></tr></tbody></table>`);
      }
    }
    const grandTotal = tables.length > 1 ? `<div style="margin-top:6px;text-align:right;font-weight:700;font-size:13px;">整单合计：${order.totalQuantity} 件</div>` : '';
    tableHtml = tables.join('') + grandTotal;
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(order.number)} · 奈爵服饰补货配货单</title><style>@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:"Songti SC","SimSun","PingFang SC",serif;font-size:12px}.head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}.title{font-size:20px;font-weight:700;letter-spacing:1px}.sub{font-size:12px;color:#374151;margin-top:4px}.store-box{font-size:22px;font-weight:800;border:2px solid #000;padding:4px 14px}.meta{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 12px;margin-bottom:10px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #111827;padding:5px 4px;text-align:center;vertical-align:middle;word-break:break-all}th,tr.sub-head td{background:#f3f4f6;font-weight:700}.note{margin-top:10px;border:1px solid #111827;padding:8px 10px;min-height:44px}.sign{margin-top:22px;display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.sign div{border-bottom:1px solid #4b5563;padding-bottom:5px}</style></head><body><div class="head"><div><div class="title">奈爵服饰 · 补货配货单</div><div class="sub">出货仓：${esc(order.sourceWarehouseName)}</div></div><div class="store-box">${esc(order.storeName)}</div></div><div class="meta"><div><strong>单据编号：</strong><span style="font-family:monospace;">${esc(order.number)}</span></div><div><strong>提交时间：</strong>${esc(formatBeijingTime(order.createdAt))}</div><div><strong>填写营业员：</strong>${esc(order.authorName)}</div><div><strong>打印时间：</strong>${esc(formatBeijingTime(order.printedAt ?? new Date().toISOString()))}</div><div><strong>打印次数：</strong>第 ${Math.max(1, order.printCount)} 次</div><div><strong>整单补货总数：</strong><strong>${order.totalQuantity} 件</strong></div></div>${tableHtml}<div class="note"><strong>门店备注 / 辅料需求：</strong>${esc(order.note || '—')}</div><div class="sign"><div>配货人：</div><div>复核 / 打包：</div><div>快递单号：${esc(order.trackings.map(t => t.no).join(' / '))}</div></div></body></html>`;
}
export function openReplenishmentPrintWindow(order: ReplenishmentOrderDetailDto): void {
  const iframe = document.createElement('iframe');
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (doc) { doc.open(); doc.write(buildReplenishmentA4PrintHtml(order)); doc.close(); setTimeout(() => { iframe.contentWindow?.focus(); iframe.contentWindow?.print(); setTimeout(() => iframe.remove(), 2000); }, 150); }
}
export function buildWindowsAutoPrintAgentBat(origin: string, printToken: string, printerMatch = '1106'): { readonly filename: string; readonly content: string } {
  const ps1 = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing
$createdNew=$false; $mtx=[System.Threading.Mutex]::new($true,'Local\\NaijueReplenishAutoPrint',[ref]$createdNew); if(-not $createdNew){ exit 0 }
$apiBase='${origin.replace(/'/g, "''")}/api/replenishment/print-agent'; $token='${printToken.replace(/'/g, "''")}'; $match='${printerMatch.replace(/'/g, "''")}'
function Find-TargetPrinter { $l=Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue; return ($l|Where-Object{$_.Name -like "*$match*"}|Select-Object -First 1) }
function Get-PrinterHealth($p) { if(-not $p){return @{status='ERROR';msg='未找到 HP 1106 打印机'}}; if($p.WorkOffline -or $p.PrinterStatus -eq 7){return @{status='ERROR';msg='打印机脱机'}}; if($p.DetectedErrorState -in @(4,5,6,8,9)){return @{status='ERROR';msg='打印机缺纸或卡纸'}}; return @{status='ONLINE';msg=''} }
function Print-ReplenishmentOrder($pn,$o) {
  $doc=[System.Drawing.Printing.PrintDocument]::new(); $doc.PrinterSettings.PrinterName=$pn; $doc.DocumentName="Naijue-BH-$($o.number)"
  $script:grps=@($o.lines|Group-Object{"$($_.productCode)|$($_.colorName)|$($_.fitName)"}); $script:allSz=@($o.lines|ForEach-Object{$_.sizeName}|Select-Object -Unique); $script:bands=@(); for($k=0;$k -lt $script:allSz.Count;$k+=7){ $end=[math]::Min($k+6,$script:allSz.Count-1); $bSz=@($script:allSz[$k..$end]); $bRows=@($script:grps|Where-Object{ @($_.Group|Where-Object{$bSz -contains $_.sizeName}).Count -gt 0 }); if($bRows.Count -gt 0){ $script:bands+=,@($bSz,$bRows) } }; $script:bi=0; $script:ri=0; $script:pg=1; $script:noteOff=0; $script:noteTxt="门店备注：$($o.note)"
  $doc.add_PrintPage({ param($s,$e); $g=$e.Graphics; $ox=45; $y=40; $w=700; $maxY=$e.MarginBounds.Bottom-20; if($maxY -lt 900){$maxY=1040}; $pen=[System.Drawing.Pen]::new([System.Drawing.Color]::Black,0.8); $br=[System.Drawing.Brushes]::Black; $sfC=[System.Drawing.StringFormat]::new(); $sfC.Alignment='Center'; $sfC.LineAlignment='Center'
    $fT=[System.Drawing.Font]::new('SimSun',16,[System.Drawing.FontStyle]::Bold); $fS=[System.Drawing.Font]::new('SimSun',18,[System.Drawing.FontStyle]::Bold); $fM=[System.Drawing.Font]::new('SimSun',10); $fB=[System.Drawing.Font]::new('SimSun',9,[System.Drawing.FontStyle]::Bold)
    $g.DrawString("奈爵服饰 · 补货配货单（第$($script:pg)页）",$fT,$br,$ox,$y); $g.DrawString("出货仓：$($o.sourceWarehouseName)",$fM,$br,$ox,$y+26); $g.DrawRectangle($pen,$ox+$w-210,$y,210,40); $g.DrawString([string]$o.storeName,$fS,$br,[System.Drawing.RectangleF]::new($ox+$w-210,$y,210,40),$sfC)
    $y+=50; $g.DrawLine($pen,$ox,$y,$ox+$w,$y); $y+=10; $g.DrawString("单据编号：$($o.number)  提交日期：$($o.businessDate)  营业员：$($o.authorName)  总数：$($o.totalQuantity)件",$fM,$br,$ox,$y); $y+=24
    while($script:bi -lt $script:bands.Count){
      $bSz=$script:bands[$script:bi][0]; $bRows=$script:bands[$script:bi][1]
      if($y+48 -gt $maxY-110){ $script:pg++; $e.HasMorePages=$true; return }
      $cols=@('序','存货名称','款号','颜色/版型')+$bSz+@('数量'); $szW=[math]::Floor(308/[math]::Max(1,$bSz.Count)); $cw=@(30,140,96,76)+@($bSz|ForEach-Object{$szW})+@(50)
      $cx=$ox; for($i=0;$i -lt $cols.Count;$i++){$g.DrawRectangle($pen,$cx,$y,$cw[$i],24);$g.DrawString([string]$cols[$i],$fB,$br,[System.Drawing.RectangleF]::new($cx,$y,$cw[$i],24),$sfC);$cx+=$cw[$i]}; $y+=24
      while($script:ri -lt $bRows.Count){
        if($y+24 -gt $maxY-110){ $script:pg++; $e.HasMorePages=$true; return }
        $grp=$bRows[$script:ri]; $f=$grp.Group[0]; $rt=($grp.Group|Where-Object{$bSz -contains $_.sizeName}|Measure-Object -Property quantity -Sum).Sum
        $cl=[string]$f.colorName; if($f.fitName -and $f.fitName -ne '均码' -and $f.fitName -ne '标准'){$cl="$cl/$($f.fitName)"}
        $vals=@([string]($script:ri+1),[string]$f.productName,[string]$f.productCode,$cl); foreach($sz in $bSz){$bySku=@($grp.Group|Where-Object{$_.sizeName -eq $sz}|Group-Object skuId|ForEach-Object{($_.Group|Measure-Object -Property quantity -Sum).Sum}|Where-Object{$_ -gt 0});$vals+=$(if($bySku.Count -gt 0){($bySku -join '+')}else{''})}; $vals+=[string]$rt
        $cx=$ox; for($i=0;$i -lt $vals.Count;$i++){$g.DrawRectangle($pen,$cx,$y,$cw[$i],24);$g.DrawString($vals[$i],$fM,$br,[System.Drawing.RectangleF]::new($cx,$y,$cw[$i],24),$sfC);$cx+=$cw[$i]}; $y+=24; $script:ri++
      }
      $script:bi++; $script:ri=0; if($script:bi -lt $script:bands.Count){ $y+=10 }
    }
    $y+=12; if($y+110 -gt $maxY -and $y -gt 200){ $script:pg++; $e.HasMorePages=$true; return }; $rem=$script:noteTxt.Substring($script:noteOff); $avail=[math]::Max(64, $maxY-$y-44); $cf=0; $lf=0; $szm=$g.MeasureString($rem,$fM,[System.Drawing.SizeF]::new($w-16,$avail-14),[System.Drawing.StringFormat]::GenericTypographic,[ref]$cf,[ref]$lf); if($cf -lt 1 -and $rem.Length -gt 0){ $cf=$rem.Length }; $chunk=$rem.Substring(0,$cf); $nh=[math]::Max(64,[math]::Min($avail,[math]::Ceiling($szm.Height)+14)); $g.DrawRectangle($pen,$ox,$y,$w,$nh); $g.DrawString($chunk,$fM,$br,[System.Drawing.RectangleF]::new($ox+8,$y+6,$w-16,$nh-12)); $script:noteOff+=$cf; if($script:noteOff -lt $script:noteTxt.Length){ $script:pg++; $e.HasMorePages=$true; return }; $y+=$nh+18; $g.DrawString('配货人：__________________  复核/打包：__________________  快递单号：__________________',$fM,$br,$ox,$y); $e.HasMorePages=$false })
  $doc.Print()
}
$ackFile=Join-Path $PSScriptRoot 'pending-ack.json'; $pendingAck=@{}; if(Test-Path $ackFile){ try{ $rawAck=Get-Content $ackFile -Raw|ConvertFrom-Json; foreach($k in $rawAck.PSObject.Properties.Name){ $pendingAck[$k]=if($rawAck.$k -eq 'PRINTING'){'PRINTING'}else{'PRINTED'} } }catch{} }
function Save-AckState { $tmp="$ackFile.tmp"; [IO.File]::WriteAllText($tmp,($pendingAck|ConvertTo-Json -Compress)); Move-Item -LiteralPath $tmp -Destination $ackFile -Force }
while($true){ try{ foreach($ackId in @($pendingAck.Keys)){ if($pendingAck[$ackId] -ne 'PRINTED'){ continue }; try{ Invoke-RestMethod -Method Post -Uri "$apiBase/$ackId/ack" -Headers @{'X-Naijue-Print-Token'=$token;'Content-Type'='application/json'} -Body '{}' -TimeoutSec 15|Out-Null; $pendingAck.Remove($ackId); Save-AckState }catch{} }; $p=Find-TargetPrinter; $h=Get-PrinterHealth $p; $hasInterrupted=(@($pendingAck.Values)|Where-Object{$_ -eq 'PRINTING'}).Count -gt 0; if($hasInterrupted -and $h.status -eq 'ONLINE'){ $h=@{status='ERROR';msg='上次自动打印异常中断，请核对纸面后在补货表手工确认或补打'} }; $body=@{printerName=$(if($p){$p.Name}else{$null});printerStatus=$h.status;errorMessage=$h.msg;pendingAckIds=@($pendingAck.Keys)}|ConvertTo-Json -Compress; $res=Invoke-RestMethod -Method Post -Uri "$apiBase/poll" -Headers @{'X-Naijue-Print-Token'=$token;'Content-Type'='application/json; charset=utf-8'} -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 15; if($res.resolvedAckIds){ $changed=$false; foreach($rid in $res.resolvedAckIds){ if($pendingAck[$rid] -eq 'PRINTING'){ $pendingAck.Remove($rid); $changed=$true } }; if($changed){ Save-AckState } }; if($h.status -eq 'ONLINE' -and $res.orders){ foreach($ord in $res.orders){ if(-not $pendingAck.ContainsKey($ord.id)){ $pendingAck[$ord.id]='PRINTING'; try{ Save-AckState }catch{ $pendingAck.Remove($ord.id); throw }; Print-ReplenishmentOrder $p.Name $ord; $pendingAck[$ord.id]='PRINTED'; Save-AckState }; if($pendingAck[$ord.id] -eq 'PRINTED'){ Invoke-RestMethod -Method Post -Uri "$apiBase/$($ord.id)/ack" -Headers @{'X-Naijue-Print-Token'=$token;'Content-Type'='application/json'} -Body '{}' -TimeoutSec 15|Out-Null; $pendingAck.Remove($ord.id); Save-AckState } } } } catch {}; Start-Sleep -Seconds 10 }`;
  const bytes = new TextEncoder().encode('\uFEFF' + ps1); let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  const content = ['@echo off', 'chcp 65001 >nul', 'set "NAIJUE_BAT_SRC=%~f0"', 'powershell -NoProfile -Command "$ErrorActionPreference=\'Stop\';$dir=Join-Path ([Environment]::GetFolderPath(\'LocalApplicationData\')) \'NaijueReplenishPrinter\';New-Item -ItemType Directory -Force -Path $dir|Out-Null;$lines=Get-Content -LiteralPath $env:NAIJUE_BAT_SRC;$i=[Array]::IndexOf($lines,\'::NAIJUE_B64_START::\');$b64=($lines[($i+1)..($lines.Length-1)] -join \'\');$ps1=Join-Path $dir \'auto-print.ps1\';[IO.File]::WriteAllBytes($ps1,[Convert]::FromBase64String($b64));$vbs=Join-Path ([Environment]::GetFolderPath(\'Startup\')) \'NaijueReplenishAutoPrint.vbs\';$q=[string][char]34;$cmd=\'powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \'+$q+$q+$ps1.Replace($q,$q+$q)+$q+$q;[IO.File]::WriteAllText($vbs,\'CreateObject(\'+$q+\'Wscript.Shell\'+$q+\').Run \'+$q+$cmd+$q+\', 0, False\',[Text.Encoding]::Unicode);Start-Process wscript.exe -ArgumentList ($q+$vbs+$q)"', 'if errorlevel 1 (echo 安装失败，请检查权限或重试！ & pause & exit /b 1)', 'echo 奈爵补货单 HP 1106 自动打印守护已安装并开机自启！', 'pause', 'exit /b 0', '::NAIJUE_B64_START::', ...(b64.match(/.{1,76}/g) ?? [])].join('\r\n') + '\r\n';
  return { filename: '奈爵补货自动打印守护-HP1106安装.bat', content };
}
