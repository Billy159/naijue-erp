const CITY_RULES: readonly (readonly [RegExp, string, string, string])[] = [
  [/杭州|丁桥|多立方|下沙|临平|西湖|萧山|滨江|余杭|富阳|临安|建德|桐庐|淳安/, '浙江', '杭州', 'hz'],
  [/金华|义乌|兰溪|永康|东阳|浦江|武义|磐安/, '浙江', '金华', 'jh'],
  [/宁波|余姚|宁海|慈溪|奉化|象山/, '浙江', '宁波', 'nb'],
  [/舟山|普陀|定海|岱山|嵊泗/, '浙江', '舟山', 'zs'],
  [/台州|临海|温岭|玉环|天台|仙居|三门|椒江|黄岩|路桥/, '浙江', '台州', 'tz'],
  [/温州|世贸|大西洋|乐清|瑞安|永嘉|苍南|平阳|龙港/, '浙江', '温州', 'wz'],
  [/绍兴|嵊州|诸暨|新昌|上虞|柯桥/, '浙江', '绍兴', 'sx'],
  [/嘉兴|海宁|桐乡|平湖|嘉善|海盐/, '浙江', '嘉兴', 'jx'],
  [/湖州|德清|长兴|安吉/, '浙江', '湖州', 'huz'],
  [/衢州|江山|龙游|常山|开化/, '浙江', '衢州', 'qz'],
  [/丽水|龙泉|青田|缙云|遂昌/, '浙江', '丽水', 'ls'],
  [/合肥|巢湖|肥东|肥西|长丰|庐江/, '安徽', '合肥', 'hf'],
  [/六安|舒城|霍邱|金寨|霍山/, '安徽', '六安', 'la'],
  [/芜湖|马鞍山|安庆|蚌埠|阜阳|宣城|铜陵|池州|黄山|滁州|宿州|淮南|淮北|亳州/, '安徽', '', 'ah'],
  [/无锡|宜兴|江阴/, '江苏', '无锡', 'wx'],
  [/苏州|昆山|常熟|张家港|太仓/, '江苏', '苏州', 'sz'],
  [/南京|常州|南通|扬州|镇江|泰州|盐城|徐州|淮安|连云港|宿迁/, '江苏', '', 'js'],
  [/上海/, '上海', '上海', 'sh'],
];

export function inferWarehouseProvince(name: string, hallName?: string | null): string {
  const source = `${name} ${hallName ?? ''}`;
  for (const [pattern, province] of CITY_RULES) {
    if (pattern.test(source)) return province;
  }
  return '';
}

export function inferWarehouseCity(name: string, hallName?: string | null): string {
  const source = `${name} ${hallName ?? ''}`;
  for (const [pattern, , city] of CITY_RULES) {
    const match = pattern.exec(source);
    if (match) return city || match[0];
  }
  const trimmed = name.trim();
  if (/^[\u4e00-\u9fa5]{2}/.test(trimmed)) return trimmed.slice(0, 2);
  return '';
}

export function inferWarehouseInitials(name: string, city: string, hallName?: string | null): string {
  const matched = CITY_RULES.find(([, , c]) => c && c === city);
  return `${name} ${matched?.[1] ?? ''} ${city} ${matched?.[3] ?? ''} ${hallName ?? ''}`.toLowerCase();
}

export function findMainWarehouseId(warehouses: readonly { id: string; name: string }[]): string {
  return warehouses.find(w => w.name.includes('多立方总仓'))?.id
    ?? warehouses.find(w => w.name.includes('总仓'))?.id
    ?? '';
}

export interface StaffOrderOption {
  readonly id: string;
  readonly name: string;
  readonly hallId: string | null;
  readonly hallName: string | null;
}

export function isSameResponsibleHall(
  staff: Pick<StaffOrderOption, 'id' | 'hallId'>,
  options: { readonly currentEmployeeId?: string | null; readonly currentHallId?: string | null },
): boolean {
  const myEmpId = options.currentEmployeeId ?? null;
  const myHallId = options.currentHallId ?? null;
  if (myEmpId && staff.id === myEmpId) return true;
  return myHallId !== null ? staff.hallId === myHallId : staff.hallId === null;
}

export function orderedResponsibleStaff<T extends StaffOrderOption>(
  staff: readonly T[],
  options: { readonly currentEmployeeId?: string | null; readonly currentHallId?: string | null },
): T[] {
  const myEmpId = options.currentEmployeeId ?? null;
  const hallInfo = (s: T) => {
    const label = s.hallName?.trim() || '总部';
    const isHq = !s.hallId || !s.hallName?.trim() || label === '总部';
    if (isHq) {
      return { provinceRank: 0, province: '浙江', isHangzhou: true, isMain: true, city: '杭州', hall: '总部' };
    }
    const province = inferWarehouseProvince(label);
    const city = inferWarehouseCity(label);
    const isZj = province === '浙江' || (!province && city === '杭州');
    return {
      provinceRank: isZj ? 0 : province ? 1 : 2,
      province: isZj ? '浙江' : province,
      isHangzhou: city === '杭州',
      isMain: label.includes('多立方'),
      city,
      hall: label,
    };
  };
  return [...staff].sort((a, b) => {
    const aSelf = Number(Boolean(myEmpId && a.id === myEmpId));
    const bSelf = Number(Boolean(myEmpId && b.id === myEmpId));
    if (bSelf !== aSelf) return bSelf - aSelf;
    const aSame = Number(isSameResponsibleHall(a, options));
    const bSame = Number(isSameResponsibleHall(b, options));
    if (bSame !== aSame) return bSame - aSame;
    const ai = hallInfo(a);
    const bi = hallInfo(b);
    return (
      ai.provinceRank - bi.provinceRank
      || ai.province.localeCompare(bi.province, 'zh-CN')
      || Number(bi.isHangzhou) - Number(ai.isHangzhou)
      || Number(bi.isMain) - Number(ai.isMain)
      || ai.city.localeCompare(bi.city, 'zh-CN')
      || ai.hall.localeCompare(bi.hall, 'zh-CN')
      || a.name.localeCompare(b.name, 'zh-CN')
    );
  });
}
