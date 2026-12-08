import type {
  ShotCategory,
  ShotPlan,
  ShotPlanScene,
  ShotRecipe,
  ShotTarget
} from './types'

export const SHOT_RECIPES: ShotRecipe[] = [
  {
    id: 'hook-cold-open',
    name: '冷开场直给',
    category: 'hook',
    targets: ['cut', 'creator'],
    intent: '用结果或最强画面在前两秒抓住注意力',
    description: '直接展示成品、结果或最有冲击力的一帧，不解释背景。',
    durationMs: { min: 900, typical: 1800, max: 3200 },
    camera: '固定或快速推近',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'zoom_in',
    sound: '低频 hit 或短促 whoosh',
    cutHint: '把最有信息量的一帧放在第 0 秒，不要加片头。',
    creatorPrompt: 'Open on the strongest result frame, no logo, no intro, immediate payoff.',
    keywords: ['开场', '钩子', '结果', '冲击', 'hook', 'cold open']
  },
  {
    id: 'hook-question',
    name: '问题钩子',
    category: 'hook',
    targets: ['cut', 'creator'],
    intent: '用一句具体问题制造缺口',
    description: '字幕或旁白提出用户真实关心的问题，画面同时给出部分答案。',
    durationMs: { min: 1200, typical: 2200, max: 3600 },
    camera: '缓慢推近',
    transitionIn: '淡入',
    transitionOut: '硬切',
    cutMotion: 'zoom_in',
    sound: '轻 whoosh + 字幕打字声',
    cutHint: '问题要具体，不要用“你知道吗”这类空钩子。',
    creatorPrompt: 'Ask one concrete audience question, show a partial answer on screen.',
    keywords: ['问题', '疑问', '钩子', 'question', 'hook']
  },
  {
    id: 'hook-kinetic-type',
    name: '动态字钩子',
    category: 'hook',
    targets: ['cut', 'creator'],
    intent: '用大字和节奏代替画面素材',
    description: '三到五个关键词逐拍出现，适合没有实拍素材的发布片。',
    durationMs: { min: 1200, typical: 2400, max: 4000 },
    camera: '平面镜头，字块位移',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'none',
    sound: '每拍一个打字或点击声',
    cutHint: '关键词控制在 3-5 个，每个不超过 6 个字。',
    creatorPrompt: 'Kinetic typography with 3-5 short phrases, one beat per phrase.',
    keywords: ['文字', '大字', '动态字', 'typography', 'kinetic']
  },
  {
    id: 'context-problem',
    name: '问题场景',
    category: 'context',
    targets: ['cut', 'creator'],
    intent: '用最短时间交代用户处在什么困境',
    description: '一个真实使用场景或错误示范，让后面的产品出现有理由。',
    durationMs: { min: 1400, typical: 2800, max: 4800 },
    camera: '手持或固定中景',
    transitionIn: '硬切',
    transitionOut: '动作接动作',
    cutMotion: 'pan_left',
    sound: '环境声 + 轻微低频',
    cutHint: '不要解释公司历史，只展示问题发生的瞬间。',
    creatorPrompt: 'Show one recognizable problem moment, no backstory.',
    keywords: ['问题', '痛点', '场景', '困境', 'problem']
  },
  {
    id: 'reveal-product',
    name: '产品揭示',
    category: 'reveal',
    targets: ['cut', 'creator'],
    intent: '让产品第一次完整出现',
    description: '从遮挡、包装或暗处拉出产品，配合一个明确的主光。',
    durationMs: { min: 1600, typical: 3000, max: 5200 },
    camera: '拉远或环绕',
    transitionIn: '动作接动作',
    transitionOut: '硬切',
    cutMotion: 'zoom_out',
    sound: '揭示音 + 音乐进入主段',
    cutHint: '产品第一次出现要完整、干净，不要被字幕挡住。',
    creatorPrompt: 'Single clean product reveal, one hero light, no clutter.',
    keywords: ['产品', '揭示', '亮相', 'reveal', 'product']
  },
  {
    id: 'reveal-unbox',
    name: '开箱揭示',
    category: 'reveal',
    targets: ['cut', 'creator'],
    intent: '用开箱动作制造期待',
    description: '从包装、保护膜或抽屉中取出产品，动作连续不断。',
    durationMs: { min: 1800, typical: 3600, max: 6000 },
    camera: '俯拍或近景跟手',
    transitionIn: '硬切',
    transitionOut: '动作接动作',
    cutMotion: 'zoom_in',
    sound: '包装摩擦、卡扣、放置声',
    cutHint: '只保留一个开箱动作，不要展示完整流程。',
    creatorPrompt: 'One continuous unboxing action, tactile sound, no step list.',
    keywords: ['开箱', '包装', 'unbox', 'reveal']
  },
  {
    id: 'reveal-macro',
    name: '微距细节',
    category: 'detail',
    targets: ['cut', 'creator'],
    intent: '用材质和工艺证明品质',
    description: '极近距离展示纹理、接缝、屏幕或按键，配一个缓慢移动。',
    durationMs: { min: 1200, typical: 2400, max: 4200 },
    camera: '微距推近',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'zoom_in',
    sound: '细节摩擦声或静音',
    cutHint: '每个微距只讲一个品质点，不要连续堆三个。',
    creatorPrompt: 'Extreme close-up on one material or craft detail, slow creep.',
    keywords: ['细节', '材质', '微距', 'macro', 'detail']
  },
  {
    id: 'ui-rebuild',
    name: '界面重建',
    category: 'ui',
    targets: ['cut', 'creator'],
    intent: '用 HTML 重建真实界面，镜头可以飞进去',
    description: '按截图重建产品 UI，让镜头在界面内部移动，而不是录屏。',
    durationMs: { min: 1800, typical: 3600, max: 7000 },
    camera: '屏幕空间推近或平移',
    transitionIn: '从上一个元素长出来',
    transitionOut: '界面元素接住下一镜',
    cutMotion: 'zoom_in',
    sound: '轻 UI 点击、滑动声',
    cutHint: '界面文字在镜头停稳时必须可读，不要全程运动。',
    creatorPrompt: 'Rebuild the real product UI in HTML and move the camera inside it.',
    keywords: ['界面', 'UI', 'app', '屏幕', '界面演示', '重建']
  },
  {
    id: 'ui-flow',
    name: '操作流',
    category: 'ui',
    targets: ['cut', 'creator'],
    intent: '用一个连续操作展示功能结果',
    description: '从点击到结果只保留关键状态，用同一根视觉线串起来。',
    durationMs: { min: 2200, typical: 4200, max: 8000 },
    camera: '跟随操作路径',
    transitionIn: '元素延续',
    transitionOut: '结果放大',
    cutMotion: 'pan_right',
    sound: '点击、加载、完成提示音',
    cutHint: '最多三个状态：点击、处理中、结果。',
    creatorPrompt: 'One continuous UI flow: click, processing, result. No screen recorder chrome.',
    keywords: ['操作', '流程', '功能', '演示', 'flow', 'demo']
  },
  {
    id: 'proof-feature',
    name: '功能证据',
    category: 'proof',
    targets: ['cut', 'creator'],
    intent: '用一个可见结果证明一个卖点',
    description: '同一画面里出现操作和结果，避免口播说“很强大”。',
    durationMs: { min: 1800, typical: 3400, max: 6000 },
    camera: '固定中近景',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'none',
    sound: '结果出现时一个确认音',
    cutHint: '一镜只证明一个卖点，结果要在画面里看得见。',
    creatorPrompt: 'Show one feature producing one visible result, no abstract claims.',
    keywords: ['功能', '卖点', '证据', 'feature', 'proof']
  },
  {
    id: 'proof-before-after',
    name: '前后对比',
    category: 'proof',
    targets: ['cut', 'creator'],
    intent: '用同一构图的前后差异证明效果',
    description: '保持机位和构图一致，只改变结果，用擦除或硬切对比。',
    durationMs: { min: 1800, typical: 3200, max: 5600 },
    camera: '固定机位',
    transitionIn: '硬切',
    transitionOut: '擦除',
    cutMotion: 'none',
    sound: '切换 whoosh 或对比 hit',
    cutHint: '前后必须同机位同构图，否则观众不会相信。',
    creatorPrompt: 'Same framing before and after, one variable changed.',
    keywords: ['对比', '前后', '效果', 'before after', 'proof']
  },
  {
    id: 'proof-data',
    name: '数据打点',
    category: 'proof',
    targets: ['cut', 'creator'],
    intent: '用一个数字或图表建立可信度',
    description: '数字从 0 增长到目标值，配一个简洁图表或进度条。',
    durationMs: { min: 1400, typical: 2600, max: 4600 },
    camera: '固定图形镜头',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'none',
    sound: '数字滚动声 + 落点音',
    cutHint: '只保留一个最关键数字，并标出来源。',
    creatorPrompt: 'One key number counts up with a minimal chart and a source line.',
    keywords: ['数据', '数字', '增长', '图表', 'data', 'chart']
  },
  {
    id: 'proof-testimonial',
    name: '真实证言',
    category: 'proof',
    targets: ['cut', 'creator'],
    intent: '用真实用户一句话建立信任',
    description: '保留用户原话和身份，不要写成广告腔。',
    durationMs: { min: 2200, typical: 4200, max: 7000 },
    camera: '固定采访或字幕卡',
    transitionIn: '淡入',
    transitionOut: '硬切',
    cutMotion: 'none',
    sound: '原声优先，音乐降低',
    cutHint: '只留一句最有信息量的话，不要剪成口号。',
    creatorPrompt: 'One real customer sentence with identity, keep original voice.',
    keywords: ['证言', '用户', '评价', '口碑', 'testimonial']
  },
  {
    id: 'proof-tutorial',
    name: '步骤演示',
    category: 'proof',
    targets: ['cut', 'creator'],
    intent: '用三步以内讲清一个用法',
    description: '每一步只保留一个动作和一个结果，步骤之间用同一元素连接。',
    durationMs: { min: 2400, typical: 4800, max: 9000 },
    camera: '俯拍或屏幕空间',
    transitionIn: '硬切',
    transitionOut: '动作接动作',
    cutMotion: 'pan_right',
    sound: '步骤点击声，逐步升高',
    cutHint: '最多三步；第四步开始观众会失去耐心。',
    creatorPrompt: 'Three steps maximum, one action and one result per step.',
    keywords: ['教程', '步骤', '用法', 'tutorial', 'how to']
  },
  {
    id: 'transition-match-cut',
    name: '匹配剪辑',
    category: 'transition',
    targets: ['cut', 'creator'],
    intent: '用相同形状或动作把两镜接住',
    description: '前后镜头共享一个圆形、线条、手势或运动方向，让切点消失。',
    durationMs: { min: 600, typical: 1200, max: 2200 },
    camera: '保持运动方向一致',
    transitionIn: '形状匹配',
    transitionOut: '形状匹配',
    cutMotion: 'none',
    sound: '一个连续 whoosh',
    cutHint: '找到两镜里真正相同的形状，不要只做叠化。',
    creatorPrompt: 'Match cut on a shared shape or motion vector, no dissolve.',
    keywords: ['匹配', '转场', '形状', 'match cut', 'transition']
  },
  {
    id: 'transition-whip-pan',
    name: '甩镜转场',
    category: 'transition',
    targets: ['cut', 'creator'],
    intent: '用快速横移和运动模糊换场',
    description: '镜头快速甩向一个方向，下一镜从同方向继续。',
    durationMs: { min: 400, typical: 900, max: 1600 },
    camera: '快速横移',
    transitionIn: '甩入',
    transitionOut: '甩出',
    cutMotion: 'pan_left',
    sound: '强 whoosh，尾部接下一镜环境声',
    cutHint: '甩镜必须带真实运动模糊，否则会像 PPT 翻页。',
    creatorPrompt: 'Fast whip pan with real motion blur, next shot continues same direction.',
    keywords: ['甩镜', '快速', '转场', 'whip pan', 'motion blur']
  },
  {
    id: 'transition-one-take',
    name: '一镜到底衔接',
    category: 'transition',
    targets: ['cut', 'creator'],
    intent: '让上一个画面的元素长成下一个画面',
    description: '输入框展开成窗口、卡片长成页面、线条变成下一镜的网格线。',
    durationMs: { min: 1200, typical: 2600, max: 5000 },
    camera: '一个连续镜头，不剪断',
    transitionIn: '元素延续',
    transitionOut: '元素延续',
    cutMotion: 'zoom_in',
    sound: '连续环境声，不要切音乐',
    cutHint: '每个边界都要有东西活下来，不能只是换画面。',
    creatorPrompt: 'One continuous camera; every boundary must carry an on-screen element forward.',
    keywords: ['一镜到底', '连续', '衔接', 'one take', 'carry']
  },
  {
    id: 'transition-speed-ramp',
    name: '速度坡',
    category: 'transition',
    targets: ['cut', 'creator'],
    intent: '用慢-快-慢制造冲击和停顿',
    description: '动作前段放慢，关键帧加速，落点恢复常速。',
    durationMs: { min: 1200, typical: 2400, max: 4200 },
    camera: '跟随动作',
    transitionIn: '动作中段',
    transitionOut: '落点硬切',
    cutMotion: 'none',
    sound: '速度变化时音乐短暂抽空',
    cutHint: '加速段一定要有运动模糊，落点要稳。',
    creatorPrompt: 'Slow-fast-slow speed ramp with motion blur and a clean landing.',
    keywords: ['速度', '坡', '慢动作', 'speed ramp', 'slow motion']
  },
  {
    id: 'detail-top-down',
    name: '俯拍平铺',
    category: 'detail',
    targets: ['cut', 'creator'],
    intent: '用俯拍把多个元素组织成一张图',
    description: '产品、配件和文字在桌面平铺，镜头缓慢拉远或横移。',
    durationMs: { min: 1600, typical: 3000, max: 5200 },
    camera: '俯拍拉远',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'zoom_out',
    sound: '轻环境声或静音',
    cutHint: '平铺元素不要超过 7 个，保持一个视觉中心。',
    creatorPrompt: 'Top-down flat lay with one visual center, slow pull back.',
    keywords: ['俯拍', '平铺', '桌面', 'top down', 'flat lay']
  },
  {
    id: 'detail-orbit',
    name: '环绕展示',
    category: 'detail',
    targets: ['cut', 'creator'],
    intent: '用环绕镜头展示立体结构',
    description: '产品保持不动，镜头绕产品移动，背景保持干净。',
    durationMs: { min: 1800, typical: 3400, max: 6000 },
    camera: '环绕或伪 3D 旋转',
    transitionIn: '硬切',
    transitionOut: '硬切',
    cutMotion: 'pan_right',
    sound: '持续低频或音乐主段',
    cutHint: '环绕角度不要超过 180 度，否则容易穿帮。',
    creatorPrompt: 'Slow orbit around the product, clean background, under 180 degrees.',
    keywords: ['环绕', '3D', '旋转', 'orbit', 'product']
  },
  {
    id: 'cta-logo',
    name: 'Logo 收束',
    category: 'cta',
    targets: ['cut', 'creator'],
    intent: '把全片元素收拢成品牌落版',
    description: '前面的元素折叠、汇聚或写出 Logo，最后停稳一秒。',
    durationMs: { min: 1200, typical: 2400, max: 4200 },
    camera: '固定或轻推',
    transitionIn: '元素收拢',
    transitionOut: '淡出',
    cutMotion: 'none',
    sound: '品牌音效 + 音乐收尾',
    cutHint: 'Logo 出现后至少停 0.8 秒，不要急着黑屏。',
    creatorPrompt: 'Elements fold into the logo lockup, hold at least 0.8 seconds.',
    keywords: ['logo', '落版', '品牌', '收尾', 'lockup']
  },
  {
    id: 'cta-endcard',
    name: '行动结尾',
    category: 'cta',
    targets: ['cut', 'creator'],
    intent: '明确告诉用户下一步做什么',
    description: '一个动作、一个入口、一句话，不同时塞多个按钮。',
    durationMs: { min: 1400, typical: 2600, max: 4600 },
    camera: '固定',
    transitionIn: '硬切',
    transitionOut: '淡出',
    cutMotion: 'none',
    sound: '一个确认音或品牌音',
    cutHint: '只保留一个 CTA，不要同时放二维码、网址和三个按钮。',
    creatorPrompt: 'One clear call to action, one destination, no clutter.',
    keywords: ['行动', '结尾', 'cta', '转化', '下载']
  },
  {
    id: 'cta-price',
    name: '价格落点',
    category: 'cta',
    targets: ['cut', 'creator'],
    intent: '用价格和权益完成最后一击',
    description: '价格、限时权益和购买入口同一画面出现，数字最大。',
    durationMs: { min: 1400, typical: 2800, max: 4800 },
    camera: '固定图形镜头',
    transitionIn: '数字放大',
    transitionOut: '淡出',
    cutMotion: 'none',
    sound: '价格落点音 + 收尾',
    cutHint: '价格必须来自真实事实，不要编造原价或折扣。',
    creatorPrompt: 'Show real price and one offer, price is the largest element.',
    keywords: ['价格', '优惠', '购买', 'price', 'offer']
  }
]

const CATEGORY_TEXT: Record<ShotCategory, string> = {
  hook: '一句话钩子，前 1.5 秒说完',
  context: '只交代问题发生的瞬间，不讲背景',
  reveal: '产品/结果第一次完整出现',
  proof: '用一个具体证据证明一个卖点',
  detail: '特写材质、交互或关键数字',
  transition: '用动作或形状接住下一镜',
  cta: '只给一个明确的下一步',
  ui: '展示真实界面和操作结果'
}

const PLATFORM_PRESETS: Record<
  string,
  { durationMs: number; sequence: ShotCategory[] }
> = {
  tiktok: {
    durationMs: 15_000,
    sequence: ['hook', 'reveal', 'proof', 'cta']
  },
  reels: {
    durationMs: 18_000,
    sequence: ['hook', 'reveal', 'detail', 'proof', 'cta']
  },
  youtube: {
    durationMs: 45_000,
    sequence: ['hook', 'context', 'reveal', 'proof', 'proof', 'detail', 'cta']
  },
  product: {
    durationMs: 30_000,
    sequence: ['hook', 'reveal', 'detail', 'proof', 'proof', 'cta']
  },
  launch: {
    durationMs: 30_000,
    sequence: ['hook', 'context', 'reveal', 'ui', 'proof', 'transition', 'cta']
  },
  generic: {
    durationMs: 30_000,
    sequence: ['hook', 'context', 'reveal', 'proof', 'detail', 'cta']
  }
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

function categoryRecipes(
  category: ShotCategory,
  target: ShotTarget
): ShotRecipe[] {
  const recipes = SHOT_RECIPES.filter(
    (recipe) => recipe.category === category && recipe.targets.includes(target)
  )
  return recipes.length > 0
    ? recipes
    : SHOT_RECIPES.filter((recipe) => recipe.category === category)
}

function scoreRecipe(recipe: ShotRecipe, brief: string): number {
  const text = normalize(brief)
  let score = 0
  for (const keyword of recipe.keywords) {
    if (text.includes(normalize(keyword))) score += 4
  }
  if (text.includes(normalize(recipe.name))) score += 6
  if (text.includes(normalize(recipe.intent))) score += 2
  return score
}

function pickRecipe(
  category: ShotCategory,
  target: ShotTarget,
  brief: string,
  used: Set<string>
): ShotRecipe {
  const candidates = categoryRecipes(category, target)
  const ranked = [...candidates].sort((left, right) => {
    const scoreDelta = scoreRecipe(right, brief) - scoreRecipe(left, brief)
    if (scoreDelta !== 0) return scoreDelta
    const leftUsed = used.has(left.id) ? 1 : 0
    const rightUsed = used.has(right.id) ? 1 : 0
    return leftUsed - rightUsed
  })
  const recipe = ranked[0] ?? SHOT_RECIPES[0]
  if (!recipe) throw new Error('镜头配方库为空')
  used.add(recipe.id)
  return recipe
}

function chooseSequence(
  platform: string,
  mode: ShotTarget,
  brief: string,
  durationMs: number
): ShotCategory[] {
  const preset = PLATFORM_PRESETS[platform] ?? PLATFORM_PRESETS.generic!
  const text = normalize(brief)
  if (mode === 'creator' && /界面|ui|app|软件|产品/.test(text)) {
    return ['hook', 'ui', 'proof', 'transition', 'cta']
  }
  if (durationMs <= 16_000) {
    return preset.sequence.slice(0, 4)
  }
  if (durationMs <= 35_000) {
    return preset.sequence.slice(0, 6)
  }
  return preset.sequence
}

function distributeDurations(
  totalMs: number,
  count: number
): number[] {
  const weightsBase = [0.82, 0.94, 1.42, 1.18, 0.9, 1.32, 1.06, 1.2, 0.86, 1.1]
  const weights = Array.from(
    { length: count },
    (_, index) => weightsBase[index % weightsBase.length] ?? 1
  )
  const sum = weights.reduce((total, value) => total + value, 0)
  const raw = weights.map((weight) => Math.round((totalMs * weight) / sum))
  const min = 700
  let cursor = 0
  return raw.map((value, index) => {
    const remaining = count - index - 1
    const max = totalMs - cursor - remaining * min
    const duration = Math.max(min, Math.min(max, value))
    cursor += duration
    return duration
  })
}

export function listShotRecipes(options: {
  query?: string
  target?: ShotTarget
  category?: ShotCategory
  limit?: number
} = {}): ShotRecipe[] {
  const query = normalize(options.query ?? '')
  const limit = Math.max(1, Math.min(100, options.limit ?? 50))
  return SHOT_RECIPES.filter((recipe) => {
    if (options.target && !recipe.targets.includes(options.target)) return false
    if (options.category && recipe.category !== options.category) return false
    if (!query) return true
    const text = normalize(
      [
        recipe.id,
        recipe.name,
        recipe.intent,
        recipe.description,
        recipe.camera,
        recipe.cutHint,
        recipe.creatorPrompt,
        ...recipe.keywords
      ].join(' ')
    )
    return text.includes(query)
  }).slice(0, limit)
}

export function buildShotPlan(input: {
  brief: string
  title?: string
  platform?: string
  mode?: ShotTarget
  durationMs?: number
  sceneCount?: number
}): ShotPlan {
  const brief = input.brief.trim()
  if (!brief) throw new Error('brief 不能为空')
  const mode = input.mode ?? 'cut'
  const platform = (input.platform ?? 'generic').trim().toLowerCase()
  const preset = PLATFORM_PRESETS[platform] ?? PLATFORM_PRESETS.generic!
  const totalDurationMs = Math.max(
    3_000,
    Math.min(180_000, Math.round(input.durationMs ?? preset.durationMs))
  )
  let sequence = chooseSequence(platform, mode, brief, totalDurationMs)
  const requestedCount = input.sceneCount
    ? Math.max(2, Math.min(12, Math.round(input.sceneCount)))
    : sequence.length
  while (sequence.length < requestedCount) {
    const insertAt = Math.max(1, sequence.length - 1)
    sequence = [...sequence.slice(0, insertAt), 'proof', ...sequence.slice(insertAt)]
  }
  sequence = sequence.slice(0, requestedCount)
  const durations = distributeDurations(totalDurationMs, sequence.length)
  const used = new Set<string>()
  const scenes: ShotPlanScene[] = sequence.map((category, index) => {
    const recipe = pickRecipe(category, mode, brief, used)
    const durationMs = durations[index] ?? Math.round(totalDurationMs / sequence.length)
    return {
      no: index + 1,
      recipeId: recipe.id,
      name: recipe.name,
      category,
      purpose: recipe.intent,
      durationMs,
      camera: recipe.camera,
      transitionIn: recipe.transitionIn,
      transitionOut: recipe.transitionOut,
      motion: recipe.cutMotion,
      sound: recipe.sound,
      cutHint: recipe.cutHint,
      creatorPrompt: recipe.creatorPrompt,
      textGuide: CATEGORY_TEXT[category]
    }
  })
  const averageShotMs = totalDurationMs / scenes.length
  const pacing =
    averageShotMs < 2_500 ? 'fast' : averageShotMs < 5_000 ? 'medium' : 'slow'
  const notes = [
    `总时长 ${(totalDurationMs / 1000).toFixed(1)} 秒，${scenes.length} 个镜头，平均 ${(averageShotMs / 1000).toFixed(1)} 秒/镜。`,
    '镜头长度应有明显长短差，建议最长镜至少是最短镜的 2-3 倍。',
    '每个转场边界都要指定一个活下来的元素，避免变成 PPT。'
  ]
  if (scenes.some((scene) => scene.recipeId === 'transition-one-take')) {
    notes.push('一镜到底镜头需要连续相机，不要在中间插入硬切。')
  }
  return {
    title: input.title?.trim() || brief.slice(0, 40),
    brief,
    platform,
    mode,
    totalDurationMs,
    shotCount: scenes.length,
    pacing,
    scenes,
    notes
  }
}
