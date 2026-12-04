/* B 站分区（tid → 名称）与分区分组
 * 说明：官方没有公开「分区树」接口，这里的 tid 表来自 ranking 接口实测抓取；
 * 运行时还会通过 view / related 接口的返回值自动学习并补齐（见 util.js learnTids）。
 */
(() => {
  const BMM = (globalThis.BMM = globalThis.BMM || {});

  BMM.TID_TNAME = {
    17: '单机游戏', 20: '宅舞', 21: '日常', 22: '鬼畜调教', 24: 'MAD·AMV', 25: 'MMD·3D', 26: '音MAD',
    27: '综合', 28: '原创音乐', 29: '音乐现场', 30: 'VOCALOID·UTAU', 31: '翻唱', 37: '人文·历史',
    47: '同人·手书', 59: '演奏', 65: '网络游戏', 71: '综艺', 75: '动物综合', 76: '美食制作',
    85: '小剧场', 86: '特摄', 95: '数码', 121: 'GMV', 122: '野生技能协会', 124: '社科·法律·心理',
    126: '人力VOCALOID', 130: '音乐综合', 136: '音游', 137: '明星综合', 138: '搞笑',
    145: '欧美电影', 146: '日本电影', 147: '国产电影', 154: '舞蹈综合', 156: '舞蹈教程',
    157: '美妆护肤', 158: '穿搭', 159: '时尚潮流', 161: '手工', 162: '绘画', 168: '国产原创相关',
    171: '电子竞技', 172: '手机游戏', 173: '桌游棋牌', 178: '科学·探索·自然', 179: '军事',
    180: '社会·美食·旅行', 182: '影视杂谈', 183: '影视剪辑', 184: '预告·资讯', 185: '国产剧',
    187: '海外剧', 193: 'MV', 198: '街舞', 199: '明星舞蹈', 200: '国风舞蹈', 201: '科学科普',
    207: '财经商业', 208: '校园学习', 210: '模玩·周边', 212: '美食侦探', 213: '美食测评',
    214: '田园美食', 215: '美食记录', 216: '鬼畜剧场', 218: '喵星人', 219: '汪星人',
    220: '动物二创', 221: '野生动物', 222: '小宠异宠', 228: '人文历史', 229: '设计·创意',
    230: '软件应用', 231: '计算机技术', 232: '科工机械', 233: '极客DIY', 241: '娱乐杂谈',
    242: '娱乐粉丝创作', 243: '乐评盘点', 244: '音乐教学', 250: '出行', 251: '三农',
    252: '仿妆cos', 253: '动漫杂谈', 254: '亲子', 255: '颜值·网红舞', 256: '短片',
    261: '影视综合', 263: '颜值安利', 265: 'AI音乐', 267: '电台'
  };

  /* 大区分组（仅用于选项页展示与「同大区」加分，不完整也无影响） */
  BMM.ZONE_GROUPS = [
    { zone: '动画', tids: [24, 25, 47, 86, 210, 253, 256] },
    { zone: '音乐', tids: [28, 29, 30, 31, 59, 130, 193, 243, 244, 265] },
    { zone: '舞蹈', tids: [20, 154, 156, 198, 199, 200, 255] },
    { zone: '游戏', tids: [17, 65, 121, 136, 171, 172, 173] },
    { zone: '知识', tids: [122, 124, 201, 207, 208, 228] },
    { zone: '科技', tids: [95, 230, 231, 232, 233] },
    { zone: '生活', tids: [21, 138, 161, 162, 229, 250, 251, 254] },
    { zone: '美食', tids: [76, 212, 213, 214, 215] },
    { zone: '动物圈', tids: [75, 218, 219, 220, 221, 222] },
    { zone: '鬼畜', tids: [22, 26, 126, 216] },
    { zone: '时尚', tids: [157, 158, 159, 252] },
    { zone: '娱乐', tids: [71, 137, 241, 242, 263] },
    { zone: '影视', tids: [85, 145, 146, 147, 182, 183, 184, 185, 187, 261] },
    { zone: '纪录片', tids: [37, 178, 179, 180] }
  ];

  /* 娱乐消遣类分区：推荐过滤时默认降权（不是屏蔽，只是不鼓励留下） */
  BMM.ENTERTAINMENT_TIDS = [22, 26, 71, 126, 137, 138, 216, 241, 242, 263];

  const tidZone = {};
  for (const g of BMM.ZONE_GROUPS) {
    for (const tid of g.tids) tidZone[tid] = g.zone;
  }
  BMM.TID_ZONE = tidZone;

  BMM.tnameOfTid = (tid) => {
    const id = Number(tid) || 0;
    if (!id) return '';
    return BMM.TID_TNAME[id] || (BMM.learnedTids && BMM.learnedTids[id]) || '';
  };

  BMM.zoneOfTid = (tid) => BMM.TID_ZONE[Number(tid)] || '';

  const entertainmentNames = new Set(
    BMM.ENTERTAINMENT_TIDS.map((tid) => BMM.TID_TNAME[tid]).filter(Boolean)
  );

  /* 判断候选视频是否属于「泛娱乐消遣」 */
  BMM.isEntertainment = (item) => {
    if (!item) return false;
    if (BMM.ENTERTAINMENT_TIDS.includes(Number(item.tid))) return true;
    if (item.tname && entertainmentNames.has(item.tname)) return true;
    return false;
  };

  /* 标题党 / 蹭热点特征 */
  BMM.CLICKBAIT_RE =
    /(震惊|笑死|破防|整活|沙雕|离谱|抽象|名场面|慎入|必看|揭秘|真相|速看|全网|绝了|看哭了|泪目|emmm|666|hhh|抖音|快手|营销号|爆料|吃瓜)/i;

  /* 选项页用的分区名（静态 + 已学习） */
  BMM.allTnameEntries = () => {
    const merged = { ...BMM.TID_TNAME, ...(BMM.learnedTids || {}) };
    return Object.keys(merged)
      .map((tid) => ({ tid: Number(tid), tname: merged[tid] }))
      .filter((x) => x.tname)
      .sort((a, b) => a.tname.localeCompare(b.tname, 'zh-Hans-CN'));
  };
})();
