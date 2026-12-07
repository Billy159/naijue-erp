import type { ReplenishmentTrackingStep } from "../../../packages/application/src/replenishment-contracts.ts";
export interface CarrierInfo { readonly code: string; readonly name: string }
export function inferCourierCarrier(trackingNo: string): CarrierInfo {
  const u = trackingNo.trim().toUpperCase();
  if (/^SF\d{10,}/.test(u)) return { code: "shunfeng", name: "顺丰速运" };
  if (/^(?:ZT|75|78|73|54|37)\d{10,}/.test(u)) return { code: "zhongtong", name: "中通快递" };
  if (/^(?:YT|YTO)\d{10,}/.test(u)) return { code: "yuantong", name: "圆通速递" };
  if (/^(?:YD|43|46|31)\d{11,}/.test(u)) return { code: "yunda", name: "韵达快递" };
  if (/^(?:JD|JDV|JDVA)\d{10,}/.test(u)) return { code: "jd", name: "京东物流" };
  if (/^(?:77|66)\d{11,}/.test(u)) return { code: "shentong", name: "申通快递" };
  if (/^(?:JT|JTS)\d{10,}/.test(u)) return { code: "jtexpress", name: "极兔速递" };
  if (/^(?:1[012]|9[6789])\d{11,}/.test(u)) return { code: "ems", name: "EMS/邮政" };
  if (/^DPK\d{10,}/.test(u)) return { code: "debangkuaidi", name: "德邦快递" };
  return { code: "auto", name: "快递包裹" };
}
const isPositiveSigned = (desc: string) => !/(?:未签收|待签收|等待签收|尚未签收|拒签)/.test(desc) && /(?:已签收|签收人|本人签收|代收点已签收|门卫签收)/.test(desc);
export const buildDirectTrackingUrl = (trackingNo: string) => `https://www.kuaidi100.com/chaxun?nu=${encodeURIComponent(trackingNo.trim())}`;
export async function fetchUpstreamTracking(input: { readonly trackingNo: string; readonly phoneLast4: string; readonly apiUrl: string | null; readonly apiKey: string | null; readonly signal?: AbortSignal }): Promise<{ readonly carrier: string; readonly isSigned: boolean; readonly tracks: readonly ReplenishmentTrackingStep[]; readonly ok: boolean }> {
  const inferred = inferCourierCarrier(input.trackingNo), ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 5000);
  const signal = input.signal ? AbortSignal.any([input.signal, ctrl.signal]) : ctrl.signal;
  try {
    if (input.apiUrl) {
      const url = new URL(input.apiUrl);
      url.searchParams.set("nu", input.trackingNo); url.searchParams.set("com", inferred.code);
      if (input.phoneLast4) url.searchParams.set("phone", input.phoneLast4);
      if (input.apiKey) url.searchParams.set("key", input.apiKey);
      const res = await fetch(url.toString(), { method: "GET", headers: { accept: "application/json" }, signal });
      if (res.ok) {
        const d = await res.json() as { readonly data?: readonly { readonly time?: string; readonly ftime?: string; readonly context?: string; readonly desc?: string }[]; readonly state?: string | number; readonly ischeck?: string | number };
        const tracks = Array.isArray(d?.data) ? d.data.map(i => ({ time: String(i.ftime ?? i.time ?? ""), description: String(i.context ?? i.desc ?? "") })).filter(t => t.description.length > 0) : [];
        if (tracks.length) return { carrier: inferred.name, isSigned: String(d.ischeck ?? "") === "1" || String(d.state ?? "") === "3" || isPositiveSigned(tracks[0]!.description), tracks, ok: true };
      }
    }
    const freeUrl = new URL("https://www.kuaidi100.com/query");
    freeUrl.searchParams.set("type", inferred.code); freeUrl.searchParams.set("postid", input.trackingNo);
    if (inferred.code === "shunfeng" && input.phoneLast4) freeUrl.searchParams.set("phone", input.phoneLast4);
    const res = await fetch(freeUrl.toString(), { method: "GET", headers: { accept: "application/json,text/plain,*/*", referer: "https://www.kuaidi100.com/", "user-agent": "Mozilla/5.0" }, signal });
    if (res.ok) {
      const d = await res.json() as { readonly status?: string; readonly state?: string; readonly ischeck?: string; readonly data?: readonly { readonly ftime?: string; readonly time?: string; readonly context?: string }[] };
      const tracks = d?.status === "200" && Array.isArray(d.data) ? d.data.map(i => ({ time: String(i.ftime ?? i.time ?? ""), description: String(i.context ?? "") })).filter(t => t.description.length > 0) : [];
      if (tracks.length) return { carrier: inferred.name, isSigned: d.ischeck === "1" || d.state === "3" || isPositiveSigned(tracks[0]!.description), tracks, ok: true };
    }
    return { carrier: inferred.name, isSigned: false, tracks: [], ok: false };
  } catch { return { carrier: inferred.name, isSigned: false, tracks: [], ok: false }; } finally { clearTimeout(timer); }
}
