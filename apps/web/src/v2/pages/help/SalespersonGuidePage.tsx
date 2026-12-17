import { useEffect, useState, type ReactNode } from 'react';
import img00 from './assets/00-browser-bookmark.webp';
import img01 from './assets/01-login.webp';
import img02 from './assets/02-settings-menu.webp';
import img03 from './assets/03-password-modal.webp';
import img03b from './assets/03b-help-entry.webp';
import img04 from './assets/04-inventory-search.webp';
import img05 from './assets/05-sales-list.webp';
import img06 from './assets/06-sales-create.webp';
import img07 from './assets/07-sales-return.webp';
import img08 from './assets/08-transfer-list.webp';
import img09 from './assets/09-transfer-create.webp';
import img10 from './assets/10-replenish-mobile-order.webp';
import img11 from './assets/11-replenish-mobile-progress.webp';
import img12 from './assets/12-replenish-pc.webp';
import img13 from './assets/13-product-drawer.webp';
const urlOf = (rel: string): string => { try { return new URL(rel, import.meta.url).href; } catch { return rel; } };
interface GuideShot { readonly id: string; readonly src: string; readonly title: string; readonly mobile?: boolean }
const S: readonly GuideShot[] = [
  { id: '00', src: urlOf(img00), title: '第 1 步：用浏览器地址栏打开系统并收藏到常驻书签栏' },
  { id: '01', src: urlOf(img01), title: '第 2 步：登录杰威亚服饰 ERP（手机号 + 初始密码 12345678）' },
  { id: '02', src: urlOf(img02), title: '第 3 步：首次登录自动进入强制改密界面' },
  { id: '03', src: urlOf(img03), title: '第 4 步：设置至少 8 位新密码后直接进入系统' },
  { id: '03b', src: urlOf(img03b), title: '常驻入口：左侧栏最下方一键打开「操作手册」（新标签不打断当前单据）' },
  { id: '04', src: urlOf(img04), title: '库存状况表：搜款号、选仓库、看颜色尺码现存量' },
  { id: '05', src: urlOf(img05), title: '销货单列表：新增开单、按日期查历史单、改未审核草稿' },
  { id: '06', src: urlOf(img06), title: '日常开单：选客户、扫码或选款、选收款抹零、点「保存并审核」' },
  { id: '07', src: urlOf(img07), title: '退货 / 换货单：业务类型切「退货」、退回数量填负数' },
  { id: '08', src: urlOf(img08), title: '调拨单列表：查门店调货与退总仓单据、点右上角新增' },
  { id: '09', src: urlOf(img09), title: '新建调拨单：选出库/入库仓、扫码或搜款填尺码、点「保存」' },
  { id: '10', src: urlOf(img10), title: '微信手机补货：选门店、搜货号/扫吊牌、看总仓余量点尺码下单', mobile: true },
  { id: '11', src: urlOf(img11), title: '微信手机查进度：10 分钟内撤回重填、发货后看物流', mobile: true },
  { id: '12', src: urlOf(img12), title: '电脑端补货表：左侧进入、新建补货单、撤回与查物流' },
  { id: '13', src: urlOf(img13), title: '商品信息抽屉：查看高清精修图、切换颜色、核对尺码规格' },
];
const byId = (id: string): GuideShot => S.find(x => x.id === id)!;
interface StepSpec { readonly tag: string; readonly title: string; readonly bullets: readonly ReactNode[]; readonly shots: readonly GuideShot[]; readonly mobilePair?: boolean }
interface SectionSpec { readonly id: string; readonly nav: string; readonly num: string; readonly title: string; readonly desc: string; readonly tip?: { readonly warn?: boolean; readonly body: ReactNode }; readonly steps: readonly StepSpec[] }
const SECTIONS: readonly SectionSpec[] = [
  {
    id: 'sec-login', nav: '1. 登录改密', num: '1', title: '浏览器打开、收藏书签栏 & 首次登录改密',
    desc: '新系统不再像以前 T+ 客户端那样在电脑桌面双击软件打开，而是直接用电脑浏览器（360 / Edge / Chrome 均可）打开网页使用。',
    tip: { body: <>💡 <strong>温馨提醒：</strong>请做到<strong>一人一号</strong>，不要共用或借用他人账号。每张销货单都会自动记在当前登录人名下，用自己账号操作才能保证后续核算个人销售业绩准确无误。</> },
    steps: [
      { tag: '第 1 步', title: '把网址复制到浏览器地址栏打开，并收藏到常驻书签栏', shots: [byId('00')], bullets: [<><strong>① 打开浏览器并粘贴网址：</strong>打开电脑上的 <strong>360 浏览器 / Edge / Chrome</strong>，把登录网址 <span className="sg-code">https://1n5635n614.goho.co/v2/</span> 复制粘贴到最顶部<strong>地址栏</strong>里，按回车即可打开。</>, <><strong>② 点右侧小星星 ★ 收藏：</strong>点击地址栏最右侧的小星星图标，<strong>③ 文件夹选「书签栏 / 收藏夹栏」后点「完成」</strong>。</>, <><strong>④ 常驻书签栏：</strong>若顶部看不到书签栏，按键盘 <strong>Ctrl + Shift + B</strong> 即可常驻显示，以后一开浏览器直接点「杰威亚服饰 ERP」秒进！</>] },
      { tag: '第 2 步', title: '输入本人手机号和初始密码登录', shots: [byId('01')], bullets: [<><strong>账号：</strong>填本人 <strong>11 位手机号</strong>；<strong>初始密码：</strong><span className="sg-code">12345678</span>。</>, <>建议勾选<strong>「记住账号」</strong>（门店电脑下次免重输手机号），点蓝色<strong>「登录」</strong>进入系统。</>] },
      { tag: '第 3 步', title: '首次登录自动进入强制改密界面', shots: [byId('02')], bullets: [<>首次登录或管理员重置密码后，系统会要求<strong>先修改初始密码</strong>，完成后才能进入业务页面；无需填写原密码。</>] },
      { tag: '第 4 步', title: '设置至少 8 位的新密码并确认', shots: [byId('03')], bullets: [<>「新密码」和「确认新密码」填本人记得住的密码（<strong>至少 8 位，不能为 12345678，也不能与原密码相同</strong>），点<strong>「确认修改并进入系统」</strong>，无需再次登录。日后可在左下角「设置 → 修改密码」使用原密码修改。</>] },
      { tag: '常驻入口', title: '记住左下角常驻「操作手册」，随时一键查阅', shots: [byId('03b')], bullets: [<><strong>① 固定位置：</strong>登录后任意页面，<strong>左侧导航栏最下方（账号栏正上方）</strong>都常驻着蓝色<strong>「操作手册」</strong>入口。</>, <><strong>② 新标签打开：</strong>遇到不熟的操作随时点一下，会在浏览器新标签页打开本手册，正在填的销货单或调拨单原样保留不会丢失。</>] },
    ],
  },
  {
    id: 'sec-inventory', nav: '2. 查库存', num: '2', title: '库存状况表（查货、查码、看各门店库存）',
    desc: '登录后默认打开的就是「库存状况表」，顾客找码或查各门店库存时用这里最快。',
    steps: [{
      tag: '查货 4 步', title: '搜款号 / 批量贴款号、选仓库、展开看尺码', shots: [byId('04')],
      bullets: [
        <><strong>① 搜款号或选仓库：</strong>「商品」框支持搜单个款号，也支持<strong>直接复制粘贴多个款号一次性批量查</strong>；「仓库」可选本店、杭州多立方总仓或留「全部仓库」看所有门店。</>,
        <><strong>② 点「查询」</strong>出库存；<strong>③ 点蓝色款号</strong>右侧立刻弹出高清精修图与规格；<strong>④ 横向看各尺码现存量</strong>，点行首箭头可折叠 / 展开颜色与门店。</>,
      ],
    }],
  },
  {
    id: 'sec-sales', nav: '3. 销货单', num: '3', title: '销货单（日常开单、扫码录单、退换货、改草稿）',
    desc: '门店每天最高频的操作都在左侧「销售管理 → 销货单」里完成。',
    tip: { warn: true, body: <>⏰ <strong>重要约定：</strong>每天晚上 <strong>22:00 前</strong>请尽量把当天门店的销货单做完并审核！正常开单、赠品和退货单核对无误后直接点<strong>「保存并审核」</strong>（审核后库存才会变动，也可审核本厅同事的未审核草稿）；如遇<strong>低于最低售价（含抹零折算）、非赠品 0 元商品或库存不足（负库存）</strong>，系统会自动拦住并引导<strong>仅保存草稿</strong>，交由仓库人员、财务或管理员核对审核。已审核单据如需修改，请联系他们弃审。</> },
    steps: [
      { tag: '列表与草稿', title: '新增开单、查历史单、修改或审核草稿', shots: [byId('05')], bullets: [<><strong>① 点右上角「+ 新增销货单」</strong>开新单；<strong>② 点日期按钮或「高级筛选」</strong>查历史单。</>, <><strong>③ 点单号或「查看」</strong>进入详情，未审核草稿本人可修改或直接点<strong>「审核」</strong>（本厅同事的正常草稿也可核对后直接审核）。</>] },
      { tag: '日常开单', title: '选客户、扫码或选款填尺码、选收款与抹零，点「保存并审核」', shots: [byId('06')], bullets: [<><strong>① 核对营业厅、出库仓与客户</strong>（门店零售选默认零售客户即可）。</>, <><strong>② 扫码枪直扫吊牌</strong>（件数自动 +1），无吊牌时手选款号填尺码；<strong>③ 选收款方式并填抹零</strong>；<strong>④ 核对无误点右上角「保存并审核」</strong>即入账完成！遇到低价、非赠品 0 元或库存不足时点<strong>「仅保存草稿」</strong>转交上级审核。</>] },
      { tag: '退货 / 换货', title: '业务类型切「退货」填负数，核对无误点「保存并审核」', shots: [byId('07')], bullets: [<><strong>① 把顶部「业务类型」从「销售」切换为「退货」</strong>。</>, <><strong>② 退货填负数（如 <span className="sg-code">-1</span>）</strong>，扫码会自动记为 -1；办理<strong>顾客换货</strong>时，先把退回的衣服做一张<strong>「退货」单</strong>（填负数），再把换出的新衣服另开一张<strong>「销售」单</strong>（填正数）；<strong>③ 核对无误后点「保存并审核」</strong>即可入账。</>] },
    ],
  },
  {
    id: 'sec-transfer', nav: '4. 调拨单', num: '4', title: '调拨单（门店互调货 / 退总仓 / 收货审核）',
    desc: '门店互调货或退回「杭州多立方」总仓，统一在左侧「库存管理 → 调拨单」操作。',
    steps: [
      { tag: '查看与收货审核', title: '查调入/调出列表，收到调入本店的货清点后直接审核', shots: [byId('08')], bullets: [<><strong>① 点「+ 新增调拨单」</strong>做新单；<strong>② 按日期/仓库筛选</strong>历史单；<strong>③ 收到总仓或他店调入本店的货</strong>，点开单据核对件数尺码无误后直接点<strong>「审核」</strong>确认收货（若调出仓库存不足将自动拦截，联系仓库人员或管理员处理）。</>] },
      { tag: '新建调拨', title: '选仓、扫码或手填尺码、看精修图核对、点「保存」', shots: [byId('09')], bullets: [<><strong>① 选出库仓（本店）与入库仓（他店或杭州多立方总仓）</strong>；<strong>② 点「扫码录入」扫吊牌或搜款号填各尺码件数</strong>（点款号可随时看精修图核对）；<strong>③ 点「保存」</strong>，等待收货门店或总仓清点审核即可。</>] },
    ],
  },
  {
    id: 'sec-replenish', nav: '5. 新版补货表', num: '5', title: '新版补货表（支持微信免登录与电脑端同步）',
    desc: '支持手机微信免登录秒开与电脑端同步查看，提交时需选择本店营业员。',
    tip: { warn: true, body: <>📢 <strong>使用提醒：</strong>请收藏或置顶微信群下发的<strong>新版补货链接</strong>。提交时请先选择<strong>所属门店与本人营业员</strong>；提交后在仓库未处理前的可撤回时间内发现填错，可一键撤回重填。</> },
    steps: [
      {
        tag: '手机微信端', title: '免登录秒开下单、可撤回时间内撤回重填、实时查物流', shots: [byId('10'), byId('11')], mobilePair: true,
        bullets: [
          <><strong>下单 4 步（左图）：</strong>① 选<strong>自己门店</strong>（自动记住）并选择<strong>本人营业员（必选）</strong>；② 搜货号或点<strong>「扫吊牌」</strong>；③ 看<strong>多立方总仓各尺码余量</strong>，轻点尺码加件数；④ 点<strong>「提交补货单」</strong>。</>,
          <><strong>查进度与撤回（右图）：</strong>① 切到<strong>「本店进度」</strong>；② 查看补货明细、状态与发货快递物流；③ 在仓库未处理前的<strong>可撤回时间内</strong>可点<strong>「撤回」</strong>自动带回明细重填。</>,
        ],
      },
      { tag: '电脑端', title: '左侧「库存管理 → 补货表」同样支持下单、撤回与查物流', shots: [byId('12')], bullets: [<><strong>① 点左侧「补货表」进入</strong>；<strong>② 点「+ 新增补货单」</strong>选本人营业员后在电脑大屏下单；<strong>③ 点列表记录</strong>查明细、可撤回时间内撤回重填以及看仓库发货物流单号。</>] },
    ],
  },
  {
    id: 'sec-product-qa', nav: '6. 精修图与问答', num: '6', title: '商品精修图查看 & 常见问题（Q&A）',
    desc: '查库存或开单时随时点款号即可看高清精修图与规格；遇到任何异常问题看下方速查。',
    steps: [{
      tag: '查精修图', title: '点击任意蓝色款号查看精修图与规格', shots: [byId('13')],
      bullets: [<>在库存表、销货单或调拨单里点一下蓝色款号，右侧立刻滑出商品资料面板：可看<strong>① 款号品名</strong>、<strong>② 各颜色高清精修图（支持放大与下载发给顾客）</strong>及<strong>③ 分类、季节、颜色与尺码组规格</strong>。</>],
    }],
  },
];
const QA_ITEMS = [
  { q: '密码忘了、或者登录提示密码错误怎么办？', a: '先核对账号是不是本人 11 位手机号、输入法有没有开大写或带空格。确实忘记新密码请直接联系 陈泽浩 重置。' },
  { q: '扫码枪扫吊牌没反应，或者扫出来乱码怎么办？', a: '先用鼠标点一下扫码框（确保光标在框里闪动）并把输入法切到英文状态再扫；若某款仍扫不出条码，先手搜款号录单，再把款号发给 陈泽浩 补录。' },
  { q: '点保存或提交补货时断网，页面提示「待确认 / 未确认」怎么办？', a: '千万不要新开一张单重复录！系统已自动锁住原单防重：等网络恢复后点提示条里的「查看保存进度 / 重试确认」即可自动核实，仍有疑问截图联系 陈泽浩。' },
  { q: '在电脑上忘了怎么操作，怎么随时打开这份手册？', a: '除了收藏当前微信链接，电脑端登录系统后点左侧导航栏最下方（账号栏正上方）常驻的蓝色「操作手册」入口，就能一键新标签页打开本页，不打断当前单据。' },
] as const;
function ShotCard({ shot, eager, onOpen }: { readonly shot: GuideShot; readonly eager?: boolean; readonly onOpen: (s: GuideShot) => void }) {
  return (
    <figure className={`sg-figure${shot.mobile ? ' sg-mobile-card' : ''}`}>
      <button type="button" className="sg-shot-btn" onClick={() => onOpen(shot)} aria-label={`放大查看：${shot.title}`}>
        <img src={shot.src} alt={shot.title} loading={eager ? 'eager' : 'lazy'} decoding="async" width={shot.mobile ? 780 : 1600} height={shot.mobile ? 1688 : 1000} />
        <span className="sg-shot-btn__zoom">点击放大高清图</span>
      </button>
      <figcaption className="sg-caption">{shot.title}</figcaption>
    </figure>
  );
}
export function SalespersonGuidePage() {
  const [activeId, setActiveId] = useState<string>('sec-login');
  const [lightbox, setLightbox] = useState<GuideShot | null>(null);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const els = SECTIONS.map(s => document.getElementById(s.id)).filter((e): e is HTMLElement => e !== null);
    const onScroll = () => {
      const y = window.scrollY + 110;
      let cur = els[0]?.id ?? 'sec-login';
      for (const el of els) if (el.offsetTop <= y) cur = el.id;
      setActiveId(cur);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      const i = S.findIndex(x => x.id === lightbox.id);
      if (e.key === 'Escape') { setLightbox(null); setZoomed(false); }
      else if (e.key === 'ArrowRight' && i >= 0 && i < S.length - 1) { setLightbox(S[i + 1]!); setZoomed(false); }
      else if (e.key === 'ArrowLeft' && i > 0) { setLightbox(S[i - 1]!); setZoomed(false); }
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', onKey); };
  }, [lightbox]);
  const idx = lightbox ? S.findIndex(x => x.id === lightbox.id) : -1;
  const openShot = (shot: GuideShot) => { setLightbox(shot); setZoomed(false); };
  return (
    <div className="sg-page" id="top">
      <header className="sg-hero">
        <div className="sg-hero__inner">
          <div className="sg-brand">
            <span className="sg-brand__logo" aria-hidden="true">杰</span>
            <div>
              <h1 className="sg-brand__title">杰威亚服饰 ERP · 门店营业员操作手册</h1>
              <p className="sg-brand__sub">免登录随手查阅 · 跟着红框编号 5 秒上手（所有金额、客户与单号均已脱敏演示）</p>
            </div>
          </div>
          <a className="sg-hero__cta" href="/v2/">进入新版系统登录 →</a>
        </div>
      </header>
      <nav className="sg-nav-wrap" aria-label="章节导航">
        <div className="sg-nav">
          {SECTIONS.map(s => (
            <a key={s.id} href={`#${s.id}`} className={`sg-nav__item${activeId === s.id ? ' is-active' : ''}`} onClick={() => setActiveId(s.id)}>{s.nav}</a>
          ))}
        </div>
      </nav>
      <main className="sg-main">
        <section className="sg-notice" aria-label="重要通知">
          <div className="sg-notice__head"><span className="sg-notice__badge">置顶必读</span><span>上线重要通知（请每位门店同事先看这 3 条）</span></div>
          <ol className="sg-notice__list">
            <li className="sg-notice__item"><span className="sg-notice__num">1</span><div><strong>一人一号 &amp; 首次登录必改密码：</strong>账号是本人<strong>手机号</strong>，初始密码 <span className="sg-code">12345678</span>，首次登录必须先改密才能进入系统；请务必用本人账号操作，方便后续准确核算个人销售业绩。任何问题联系 <strong>陈泽浩</strong>。</div></li>
            <li className="sg-notice__item"><span className="sg-notice__num">2</span><div><strong>补货表入口：</strong><span className="sg-highlight">微信群内新版补货链接与电脑端「库存管理 → 补货表」实时同步</span>，提交补货单时需选择本店营业员。</div></li>
            <li className="sg-notice__item"><span className="sg-notice__num">3</span><div><strong>销货单每日审结：</strong><span className="sg-highlight">每天晚上 22:00 前尽量把当天门店的销货单做完并审核</span>（核对无误点「保存并审核」，审核完库存才会变动；遇低价、非赠品 0 元或库存不足时仅保存草稿，交由仓库/财务/管理员审核）。</div></li>
          </ol>
        </section>
        {SECTIONS.map(sec => (
          <section className="sg-section" id={sec.id} key={sec.id}>
            <div className="sg-section__head"><span className="sg-section__num">{sec.num}</span><h2 className="sg-section__title">{sec.title}</h2></div>
            <p className="sg-section__desc">{sec.desc}</p>
            {sec.tip ? <div className={`sg-tip${sec.tip.warn ? ' sg-tip--warn' : ''}`}>{sec.tip.body}</div> : null}
            <div className="sg-steps">
              {sec.steps.map(st => (
                <article className="sg-step" key={st.title}>
                  <h3 className="sg-step__title"><span className="sg-step__tag">{st.tag}</span>{st.title}</h3>
                  <ul className="sg-bullets">{st.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
                  {st.mobilePair ? (
                    <div className="sg-mobile-grid">{st.shots.map(sh => <ShotCard key={sh.id} shot={sh} onOpen={openShot} />)}</div>
                  ) : st.shots.map(sh => <ShotCard key={sh.id} shot={sh} eager={sh.id === '01'} onOpen={openShot} />)}
                </article>
              ))}
              {sec.id === 'sec-product-qa' ? (
                <div className="sg-qa-list">
                  {QA_ITEMS.map((item, i) => (
                    <div className="sg-qa" key={item.q}>
                      <h3 className="sg-qa__q"><span className="sg-qa__q-badge">Q{i + 1}</span>{item.q}</h3>
                      <p className="sg-qa__a">{item.a}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>
        ))}
        <footer className="sg-footer">
          <div>杰威亚服饰 ERP · 门店营业员操作手册</div>
          <div>使用过程中如有任何账号、条码、库存或单据疑问，请联系 <strong>陈泽浩</strong> 处理</div>
        </footer>
      </main>
      <button type="button" className="sg-back-top" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>↑ 顶部</button>
      {lightbox ? (
        <div className="sg-lightbox" role="dialog" aria-modal="true" aria-label={lightbox.title} onClick={e => { if (e.target === e.currentTarget) { setLightbox(null); setZoomed(false); } }}>
          <div className="sg-lightbox__bar">
            <span className="sg-lightbox__title">{idx + 1}/{S.length} · {lightbox.title}</span>
            <div className="sg-lightbox__actions">
              {idx > 0 ? <button type="button" className="sg-lightbox__btn" onClick={() => { setLightbox(S[idx - 1]!); setZoomed(false); }}>上一张</button> : null}
              {idx >= 0 && idx < S.length - 1 ? <button type="button" className="sg-lightbox__btn" onClick={() => { setLightbox(S[idx + 1]!); setZoomed(false); }}>下一张</button> : null}
              <button type="button" className="sg-lightbox__btn" onClick={() => setZoomed(z => !z)}>{zoomed ? '适合屏幕' : '放大细节'}</button>
              <button type="button" className="sg-lightbox__btn" onClick={() => { setLightbox(null); setZoomed(false); }}>关闭</button>
            </div>
          </div>
          <div className={`sg-lightbox__stage${zoomed ? ' is-zoomed' : ''}`} onClick={e => { if (e.target === e.currentTarget) { setLightbox(null); setZoomed(false); } }}>
            <img className="sg-lightbox__img" src={lightbox.src} alt={lightbox.title} onClick={() => setZoomed(z => !z)} />
          </div>
          <div className="sg-lightbox__hint">轻点图片可{zoomed ? '缩小还原' : '放大查看高清红框细节'} · 点空白处或按 ESC 关闭</div>
        </div>
      ) : null}
    </div>
  );
}
