/**
 * OST vNext（HJF/KPS 统一 14 列核算体系）预留规则配置文件
 * -------------------------------------------------------------------------
 * 用途：
 *   1. 当前生产环境仍运行旧版 OST（modules/mod_ost.js + modules/ost_ledger_v41.js），本文件不侵入线上运行。
 *   2. 1:1 复刻 hjf_lab_embed.html / kps_lab_embed.html 全部规则结构，并融合当前 OST 的车间/安环/仓库/P9 特色。
 *   3. 未来 OST 系统切换后，只需补填下方标记为 `TODO(切换后填入)` 的项目号、组织名、单据前缀及特殊条件即可一键启用。
 */

// ==================== 0. 切换后只需修改这 6 处核心常量（全表自动联动） ====================
export const OST_VNEXT_CORE = {
  companyKey: 'ost_vnext',
  displayName: 'OST 领料核算',
  orgName: 'TODO_OST_ORG_NAME',          // TODO(切换后填入): 新 ERP 导出表中的「库存组织」全称
  docPrefix: 'TODO_OST_DOC_PREFIX',      // TODO(切换后填入): 新 ERP 出库单号前缀（如 CCOS / CCOST）
  // 项目号与产线集中配置：改这里自动同步到下方 32 个车间
  projects: {
    prod:    'TODO_OST_PROJ_PROD',       // 生产/冶炼/公辅通用项目号（参考 HJF: HF999999999NT9999）
    power:   'TODO_OST_PROJ_POWER',      // 电厂项目号（参考 HJF: HF999999999DC9999）
    oxygen:  'TODO_OST_PROJ_OXYGEN',     // 氧气站项目号（参考 HJF: HF999999999YQ9999）
    admin:   'TODO_OST_PROJ_ADMIN',      // 行政/后勤/食堂/人事项目号（参考 HJF: HF99999999999SSRS）
    clinic:  'TODO_OST_PROJ_CLINIC',     // 诊所医疗物资项目号（参考 HJF: HF99999999999SSED）
    it:      'TODO_OST_PROJ_IT'          // IT 信息部项目号（参考 HJF: HF99999999999SSIG）
  },
  lines: {
    prod:    '镍铁冶炼共用',              // TODO(切换后按新系统确认，如 OST 公用产线名)
    power:   '电厂共用',
    none:    '无生产线'
  }
};

// ==================== 1. 14 列标准表头（与 HJF / KPS 1:1 对齐） ====================
export const OST_VNEXT_COLS_14 = [
  'dept', 'person', 'warehouse', 'code', 'name', 'qty', 'unit',
  'project', 'line', 'usage', 'subject', 'remark', 'pickup', 'special'
];

export const OST_VNEXT_HEADERS_14 = [
  '车间', '领料人', '仓库', '物料编码', '物资名称', '数量', '单位',
  '实际项目号', '生产线', '使用位置', '收支项目', '备注', '自取/补单', '特殊情况'
];

// ==================== 2. 物理隔离存储层（与 HJF / KPS / 旧 OST 零冲突） ====================
export const OST_VNEXT_STORAGE = {
  indexedDbName: 'OST_Ledger_DB_v1',
  localKeys: {
    WORK:       'ost_vnext_work_rows_v1',
    MASTER:     'ost_vnext_master_records_v1',
    PROC:       'ost_vnext_proc_items_v1',
    STOCK_BASE: 'ost_vnext_stock_base_v1',
    OFF_STOCK:  'ost_vnext_off_stock_total_v1',
    STEEL_LIB:  'ost_vnext_steel_lib_v1',
    // 无缝继承当前 OST 面板与劳保面板已共同积累的 OST 领料人缓存，无需重新录入
    CUSTOM_MAP: 'wb_ost_dept_persons_v1'
  },
  d1Keys: {
    ledgerDb:     'ost_vnext_ledger_db',
    todaySummary: 'ost_vnext_today_summary',
    prPending:    'ost_vnext_pr_pending',
    personCache:  'ost_dept_persons_v1',       // 与现行 OST / 劳保共用，平滑过渡
    outboundDedup:'ost_vnext_14col_dedup_v1',
    yellowSlipDb: 'ost_vnext_yellow_slip_db',
    photoCheckDb: 'ost_vnext_photo_check_db'
  },
  formatScope: 'ost_vnext',
  excludedPersons: [], // TODO(按需填入): 如有需排除的跨公司人员，填于此处
  excludedDepts: []
};

// ==================== 3. 32 个 OST 标准车间映射（与 HJF 一致，唯独安环 = HSE (SAFETY)） ====================
// 说明：
//   - persons 全部留空 []，严禁混入 HJF 人名；运行时自动加载 OST 独立领料人缓存 (ost_dept_persons_v1)
//   - 仓储物流部 prefix 留空 ""（保持纯中文领料人姓名，不加英文前缀）
const P = OST_VNEXT_CORE.projects;
const L = OST_VNEXT_CORE.lines;

export const OST_VNEXT_DEPT_MAPS = [
  // 生产车间与公辅
  { keys: ['电炉一车间', '电炉一', '1#电炉', '2#电炉', '3#电炉', '4#电炉', 'FURNACE 1'], persons: [], std: '电炉一车间', prefix: 'FURNACE 1', project: P.prod, line: L.prod, type: 'prod', rank: 10 },
  { keys: ['电炉二车间', '电炉二', '5#电炉', '6#电炉', '7#电炉', '8#电炉', '电路二车间', 'FURNACE 2'], persons: [], std: '电炉二车间', prefix: 'FURNACE 2', project: P.prod, line: L.prod, type: 'prod', rank: 20 },
  { keys: ['回转窑一车间', '回转窑一', '窑一', 'ROTARY KILN 1', 'KILN 1'], persons: [], std: '回转窑一车间', prefix: 'ROTARY KILN 1', project: P.prod, line: L.prod, type: 'prod', rank: 30 },
  { keys: ['回转窑二车间', '回转窑二', '窑二', 'ROTARY KILN 2', 'KILN 2'], persons: [], std: '回转窑二车间', prefix: 'ROTARY KILN 2', project: P.prod, line: L.prod, type: 'prod', rank: 40 },
  { keys: ['机修车间', '机修', '检修车间', 'FABRIKASI'], persons: [], std: '机修车间', prefix: 'FABRIKASI', project: P.prod, line: L.prod, type: 'prod', rank: 50 },
  { keys: ['维修车间', '综合维修', '维修部', 'MAINTENANCE'], persons: [], std: '维修车间', prefix: 'MAINTENANCE', project: P.prod, line: L.prod, type: 'maint', rank: 60 },
  { keys: ['煤气站一车间', '煤气站一', '煤气一', 'GAS STATION 1'], persons: [], std: '煤气站一车间', prefix: 'GAS STATION 1', project: P.prod, line: L.prod, type: 'prod', rank: 70 },
  { keys: ['煤气站二车间', '煤气站二', '煤气二', 'GAS STATION 2'], persons: [], std: '煤气站二车间', prefix: 'GAS STATION 2', project: P.prod, line: L.prod, type: 'prod', rank: 80 },
  { keys: ['原料一车间', '原料一', 'RAW MATRIAL 1', 'RAW MATERIAL 1'], persons: [], std: '原料一车间', prefix: 'RAW MATRIAL 1', project: P.prod, line: L.prod, type: 'prod', rank: 90 },
  { keys: ['原料二车间', '原料二', 'RAW MATEIAL 2', 'RAW MATERIAL 2'], persons: [], std: '原料二车间', prefix: 'RAW MATEIAL 2', project: P.prod, line: L.prod, type: 'prod', rank: 100 },
  { keys: ['施工管理部', '土建', 'CIVIL ENGINEERING'], persons: [], std: '施工管理部', prefix: 'CIVIL ENGINEERING', project: P.prod, line: L.prod, type: 'prod', rank: 110 },
  { keys: ['质检部', '化验室', '质检中心', '检化验', '实验室', 'LABOLATORIUM', 'LABORATORIUM', 'LABORATORY'], persons: [], std: '质检部', prefix: 'LABOLATORIUM', project: P.prod, line: L.prod, type: 'lab', rank: 120 },
  { keys: ['火法码头', '码头运营中心', '码头', 'JETTY HJF', 'JETTY'], persons: [], std: '火法码头', prefix: 'JETTY HJF', project: P.prod, line: L.prod, type: 'prod', rank: 130 },
  { keys: ['设备部', '设备科', 'EQUIPMENT'], persons: [], std: '设备部', prefix: 'EQUIPMENT', project: P.prod, line: L.prod, type: 'prod', rank: 140 },
  { keys: ['氧气站', '空压站', '制氧站', '制氧车间', '制氧', 'OXYGEN STATION', 'OXYGEN'], persons: [], std: '氧气站', prefix: 'OXYGEN STATION', project: P.oxygen, line: L.prod, type: 'oxygen', rank: 150 },
  { keys: ['电仪部', '电力服务中心', '变电站', '供电车间', '电气车间', '电仪', 'ELEKTRIK', 'ELEKTRIX', 'ELECTRICAL'], persons: [], std: '电仪部', prefix: 'ELEKTRIK', project: P.prod, line: L.prod, type: 'prod', rank: 160 },
  { keys: ['调度中心', '技术调度室', '调度室', '调度', 'DISPATCH'], persons: [], std: '调度中心', prefix: 'DISPATCH', project: P.prod, line: L.prod, type: 'auto', rank: 170 },
  { keys: ['汽修厂', 'P2汽修', '运输汽修部', '汽修车间', '汽修班', '汽修', 'WORKSHOP'], persons: [], std: '汽修厂', prefix: 'WORKSHOP', project: P.prod, line: L.prod, type: 'auto', rank: 180 },
  { keys: ['电厂', '发电厂', '动力', 'POWERPLANT', 'POWER PLANT'], persons: [], std: '电厂', prefix: 'POWERPLANT', project: P.power, line: L.power, type: 'power', rank: 190 },
  { keys: ['水系统', '水泵房', '水处理车间', '水处理', '循环水', '净水站', 'POMPA AIR'], persons: [], std: '水系统', prefix: 'POMPA AIR', project: P.prod, line: L.prod, type: 'prod', rank: 200 },
  // 唯独安环区别于 HJF：OST 使用 HSE (SAFETY)
  { keys: ['安环部', '安全部', '安全科', '安环', 'HSE (SAFETY)', 'HSE(SAFETY)', 'HSE', 'SAFETY'], persons: [], std: '安环部', prefix: 'HSE (SAFETY)', project: P.prod, line: L.prod, type: 'prod', rank: 210 },
  { keys: ['环境部', '环保部', 'ENVIRONMENT'], persons: [], std: '环境部', prefix: 'ENVIRONMENT', project: P.prod, line: L.prod, type: 'prod', rank: 220 },
  { keys: ['仓储物流部', '仓储物流', '仓储部', '物流部', '仓库'], persons: [], std: '仓储物流部', prefix: '', noPrefix: true, project: P.prod, line: L.prod, type: 'warehouse_dept', rank: 230 },
  { keys: ['诊所', '医务室', '卫生所', '医疗', 'KLINIK'], persons: [], std: '诊所', prefix: 'KLINIK', project: P.prod, line: L.prod, type: 'clinic', rank: 240 },

  // 后勤、行政、食堂、IT（无生产线）
  { keys: ['中方食堂', '食堂', 'HJF KITCHEN', 'KITCHEN'], persons: [], std: '中方食堂', prefix: 'HJF KITCHEN', project: P.admin, line: L.none, type: 'canteen', rank: 250 },
  { keys: ['生产部', '生产部公共', 'PRODUKSI'], persons: [], std: '生产部', prefix: 'PRODUKSI', project: P.admin, line: L.none, type: 'admin', rank: 260 },
  { keys: ['中方行政', '现场人事行政', '行政部', 'ADM TKA'], persons: [], std: '中方行政', prefix: 'ADM TKA', project: P.admin, line: L.none, type: 'admin', rank: 270 },
  { keys: ['印方后勤服务', '后勤服务部', '后勤服务', 'GA SERVICE TKI'], persons: [], std: '印方后勤服务', prefix: 'GA SERVICE TKI', project: P.admin, line: L.none, type: 'admin', rank: 280 },
  { keys: ['印方后勤维修', '后勤维修部', '后勤维修', 'GA MTC TKI'], persons: [], std: '印方后勤维修', prefix: 'GA MTC TKI', project: P.admin, line: L.none, type: 'admin', rank: 290 },
  { keys: ['后勤运输', '后勤运输部', '运输部', 'GA Transport'], persons: [], std: '后勤运输', prefix: 'GA Transport', project: P.admin, line: L.none, type: 'admin', rank: 300 },
  { keys: ['印方人事', 'HR TKI', '人事部', '人事'], persons: [], std: '印方人事', prefix: 'HR TKI', project: P.admin, line: L.none, type: 'admin', rank: 310 },
  { keys: ['IT部门', '信息部', '信息管理', 'IT'], persons: [], std: 'IT', prefix: 'IT', project: P.it, line: L.none, type: 'admin', rank: 320 }
];

// ==================== 4. 仓库排序、现存量、气体与钢材规则（融合 HJF 排序 + 现行 OST P3/P7/P9 规则） ====================
export const OST_VNEXT_WAREHOUSE_RULES = {
  // 仓库排序权重（沿用 HJF 标准 + 融合现行 OST 的综合仓置顶 & P3/P7/P9/2105 沉底）
  whRank: [
    { kw: '通用仓', rank: 10 },
    { kw: '综合仓', rank: 20 },
    { kw: '配件仓', rank: 30 },
    { kw: '辅料仓长期资产领用', rank: 40 },
    { kw: '辅料仓生产领用', rank: 42 },
    { kw: '辅料仓一般工程领用', rank: 44 },
    { kw: '辅料仓', rank: 46 },
    { kw: '自制材料仓', rank: 48 },
    { kw: 'GD1', rank: 50 },
    { kw: 'P3二层', rank: 65 },
    { kw: 'P3', rank: 60 },
    { kw: 'P4', rank: 68 },
    { kw: 'P7', rank: 70 },
    { kw: 'P9', rank: 72 },
    { kw: '2105', rank: 74 },
    { kw: '不在账', rank: 90 },
    { kw: '不在帐', rank: 90 }
  ],
  // 现行 OST 特色保留项：P9(2105) 核对与永久总账是否继续作为独立子页签挂载
  preserveOstP9AndLedgerTabs: true,
  ostSinkKeywords: ['P3', 'P7', 'P9', '110105', '110110', '2105'],
  offAccountStockEnabled: true, // 支持不在账总现存量（10 列统一表）
  // 5 大气体统一规则（仅限五大气体，绝不误伤氧气回火器/阀门等配件）
  gasLitersPerBottle: 40,
  gasRemarkTemplate: '空瓶换满瓶{X}瓶',
  gasFiveNames: ['氧气', '氮气', '乙炔', '二氧化碳', '氩气'],
  gasAutoMatch: {
    // TODO(切换后填入): 按新 OST 物料编码替换以下 4 项
    '氧气':     { code: 'TODO_OST_O2_CODE',  warehouse: '自制材料仓', name: '氧气',     unit: '个', isLiter: false },
    '氮气':     { code: 'TODO_OST_N2_CODE',  warehouse: '自制材料仓', name: '氮气',     unit: '个', isLiter: false },
    '乙炔':     { code: 'TODO_OST_C2H2_CODE',warehouse: '综合仓',     name: '乙炔',     unit: '升', isLiter: true  },
    '二氧化碳': { code: 'TODO_OST_CO2_CODE', warehouse: '综合仓',     name: '二氧化碳', unit: '升', isLiter: true  }
  },
  steelWeightLib: {
    enabled: true, // 如新 OST 需要钢材单重换算，直接导入钢材库即生效
    codeCol: '物料编码',
    weightCol: '单根数量',
    locCol: '货位'
  }
};

// ==================== 5. 使用位置、收支项目与广义分类词典（1:1 复刻 HJF 铁律） ====================
export const OST_VNEXT_USAGE_SUBJECT_RULES = {
  // HJF 现行 7 大使用位置标准名称
  usagePositions: {
    medical:  '医疗物资',
    canteen:  '食堂物资',
    living:   '后勤生活物资（洗漱用品 床上用品等等）',
    labor:    '劳保用品',
    office:   '办公用品',
    vehicle:  '汽修',
    other:    '其他综合物资'
  },
  // 现行 OST 旧系统使用位置编码对照（供切换过渡期参考）
  legacyOstUsageCodes: {
    labor:  'SC013',
    office: 'SC015',
    other:  'SC016'
  },
  // HJF 收支项目编码矩阵（TODO: 如新 OST 科目编码有差异，只需修改对应值）
  subjects: {
    prodGeneral:   '510107',   // 生产-其他综合物资/油脂
    prodLabor:     '510129',   // 生产-劳保用品
    prodOffice:    '51010301', // 生产-办公用品
    prodMaint:     '51010605', // 维修车间-维修费
    prodVehicle:   '51010606', // 汽修/调度维修车辆
    adminGeneral:  '660206',   // 管理-其他综合物资
    adminLabor:    '660224',   // 管理-劳保用品
    adminOffice:   '66020101', // 管理-办公用品
    adminCanteen:  '660246',   // 管理-食堂物资（铁律：仅限食堂）
    adminMedical:  '660247',   // 管理-医疗物资（铁律：仅限诊所）
    adminLiving:   '660248'    // 管理-后勤生活物资
  },
  // 严格铁律开关
  strictGuards: {
    canteenSubjectOnlyForCanteen: true,     // 660246 仅限中方食堂
    medicalSubjectOnlyForClinic: true,      // 660247 仅限诊所
    maintPureNumericCodeOnlyForMaint: true, // 纯数字特殊使用位置编码仅限维修车间
    rejectedDoNotBlockDedup: true           // 已拒绝单据标灰提示，但绝不阻止重新开单
  }
};

export const OST_VNEXT_KEYWORDS = {
  office: [
    '记号笔', '油性笔', '圆珠笔', '中性笔', '签字笔', '白板笔', '荧光笔', '铅笔', '笔芯',
    'A4纸', 'A3纸', 'A5纸', 'F4纸', 'B5纸', '复印纸', '打印纸', '热敏纸', '标签纸', '便签', '便利贴',
    '笔记本', '记录本', '台账本', '交接班本', '登记本', '信封', '透明胶带', '封箱胶带', '双面胶',
    '胶水', '胶棒', '修正带', '橡皮', '直尺', '美工刀', '剪刀', '板夹', '文件夹', '文件袋', '文件盒',
    '档案袋', '档案盒', '资料册', '长尾夹', '回形针', '订书机', '订书钉', '打孔机', '过塑膜', '塑封膜',
    '白板', '白板擦', '计算器', '印泥', '印台', '印油', '碳粉', '墨盒', '墨水', '硒鼓', '色带',
    '鼠标', '键盘', '鼠标垫', 'U盘', '插排', '收纳盒', '工牌', '证件卡套', '挂绳'
  ],
  officeExclude: [
    '电工胶带', '绝缘胶带', '高压胶带', '生料带', '四氟带', '玻璃胶', '结构胶', 'PVC胶', 'AB胶',
    '耐高温胶带', '警示胶带', '防滑胶带', '铝箔胶带', '502', '卷尺', '游标卡尺', '千分尺', '水平尺',
    '铁皮剪', '钢筋剪', '管子剪', '电缆剪', '工业插座', '防爆插座', '焊条', '焊丝', '焊剂', '焊锡',
    '砂纸', '试纸', '滤纸', '卫生纸', '卷纸', '抽纸', '擦手纸', '纸巾', '餐巾纸'
  ],
  labor: [
    '手套', '呼吸器', '口罩', '防毒面具', '防尘面具', '防毒半面罩', '全面罩', '滤毒盒', '滤毒罐',
    '滤棉', '防尘棉', '安全帽', '帽衬', '下颌带', '工作帽', '电焊面罩', '防护面罩', '面屏', '护目镜',
    '防护眼镜', '电焊眼镜', '洗眼液', '耳塞', '耳罩', '劳保鞋', '安全鞋', '防砸鞋', '绝缘鞋', '雨鞋',
    '水鞋', '胶鞋', '工作服', '工装', '连体服', '防护服', '防化服', '阻燃服', '反光背心', '反光衣',
    '雨衣', '雨裤', '安全带', '安全绳', '防坠器', '护腕', '护膝', '皮围裙', '电焊围裙', '防割袖套',
    '电焊袖套', '袖套', '劳保'
  ],
  laborExclude: [
    '手电钻', '角磨机', '电锤', '切割机', '电焊机', '电动扳手', '手拉葫芦', '手推车', '手锯',
    '手动黄油枪', '手套箱', '医用口罩', '手术口罩', '氧气面罩'
  ],
  medical: [
    '试剂', '试纸', '血清', '培养基', '采血管', '药品', '注射', '针筒', '针头', '输液', '纱布',
    '绷带', '碘伏', '医用酒精', '75%酒精', '体温计', '血压计', '听诊器', '急救', '医用', '医疗',
    '创可贴', '棉签', '雾化', '氧气面罩', '处方'
  ],
  living: [
    '枕头', '被子', '床单', '被套', '凉席', '蚊帐', '洗漱', '毛巾', '牙刷', '牙膏', '沐浴露',
    '洗发水', '洗衣粉', '洗衣液', '香皂', '脸盆', '衣架', '拖鞋', '卫生纸', '抽纸', '卷纸'
  ],
  canteen: [
    '餐盒', '筷子', '勺子', '碗', '盘子', '锅', '菜刀', '砧板', '保鲜膜', '保鲜袋', '厨师',
    '围裙', '洗洁精', '百洁布', '钢丝球', '食堂'
  ],
  oil: [
    '齿轮油', '润滑油', '液压油', '机油', '黄油', '锂基脂', '润滑脂', '导热油', '变压器油',
    '空压机油', '抗磨液压油', '防冻液'
  ],
  oilExclude: [
    '油漆', '油管', '油封', '油桶', '油壶', '加油枪', '黄油枪', '滤油', '油水分离', '油刷',
    '油性笔', '除油剂', '松动剂', '自喷漆', '防锈漆', '底漆', '面漆', '沥青漆'
  ],
  largeSteel: [
    '工字钢', '槽钢', '角钢', 'H型钢', '钢板', '花纹板', '无缝钢管', '焊管', '圆钢',
    '螺纹钢', '方管', '矩形管', '轨道钢', '扁钢'
  ],
  auxProd: ['绿泥', '电极糊', '脱模剂', '铸铁模', '镁质炮泥', '炮泥', '铁沟料', '保温碳化稻壳', '稻壳', '镁碳砖', '高铝砖'],
  auxLongAsset: ['吨包袋', '吹氧管', '地包浇注料', '浇注料', '钻头', '钻杆', '取样瓢', '取样杆', '石棉绳', '快速测温热电偶', '快换接头'],
  auxProject: ['地包锚固钩', '硅酸铝纤维毡', '锚固钉', '耐火纤维']
};

// ==================== 6. 材料出库单精简导出预留配置（支持切换 16列+自取 或 14列单表） ====================
export const OST_VNEXT_OUTBOUND_EXPORT_CONFIG = {
  companyKey: 'ost_vnext',
  orgFilter: OST_VNEXT_CORE.orgName,
  dedupStorageKey: OST_VNEXT_STORAGE.d1Keys.outboundDedup,
  // TODO(切换后选择): '16col_with_pickup'（同 HJF）或 '14col_single'（同 KPS）
  mode: '16col_with_pickup',
  headers16: [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ],
  headers14: [
    '出库单号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '行备注',
    '是否配送', '黄单是否回收', '备注', '货位编码'
  ],
  deliveryDefault: '是',
  pickupDeliveryValue: '',
  yellowSlipDefault: '是'
};

// ==================== 7. P9 核对与永久总账保留配置（必保留，无缝继承现行总账数据） ====================
export const OST_VNEXT_P9_CONFIG = {
  enabled: true,
  subTabs: ['1. 工作台', '2. 今日', '3. 请购', '4. 底表', '5. P9核对', '6. P9总账'],
  p9LocCode: '2105',
  // 直接继承现行 P9 永久总账引擎与 D1 数据，切换零丢数
  reuseEngine: 'modules/ost_ledger_v41.js',
  inheritD1Keys: ['mod_ost_ledger', 'ost_ledger_v41'],
  features: {
    backfillOriginalSheet: true,      // 保留箱件清单原表回填（有 / 部分出库 / 未入库开手工单）
    audit10ColSheet: true,            // 保留 10 列现存量核对表
    inStock2105View: true,            // 保留在账物资 2105 货位视图
    restockAlertPill: true,           // 保留 P9 现存量补单提示清单
    liveStockSyncWithOstVnext: true   // 现存量与 OST vNext 14 列工作台实时共用一份底表
  }
};

// ==================== 8. 聚合导出 ====================
export const OST_VNEXT_CONFIG = {
  core: OST_VNEXT_CORE,
  cols14: OST_VNEXT_COLS_14,
  headers14: OST_VNEXT_HEADERS_14,
  storage: OST_VNEXT_STORAGE,
  deptMaps: OST_VNEXT_DEPT_MAPS,
  warehouseRules: OST_VNEXT_WAREHOUSE_RULES,
  usageSubjectRules: OST_VNEXT_USAGE_SUBJECT_RULES,
  keywords: OST_VNEXT_KEYWORDS,
  outboundExport: OST_VNEXT_OUTBOUND_EXPORT_CONFIG,
  p9: OST_VNEXT_P9_CONFIG
};

export default OST_VNEXT_CONFIG;
