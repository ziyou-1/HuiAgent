import type { FC } from 'react'
import { spring, useCurrentFrame, useVideoConfig } from 'remotion'
import { colors } from './theme'
import { Check, EmojiTile, Panel, SceneShell, useEnter } from './ui'

const rowEnter = (
  frame: number,
  fps: number,
  delay: number
): React.CSSProperties => {
  const progress = spring({
    frame: frame - delay,
    fps,
    config: { damping: 18, stiffness: 120, mass: 0.85 }
  })
  return {
    opacity: Math.max(0, Math.min(1, progress)),
    transform: `translateX(${(1 - progress) * -44}px)`
  }
}

export const IntroScene: FC = () => {
  const frame = useCurrentFrame()

  return (
    <SceneShell index={0} accent={colors.orange}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 300, left: 64, ...useEnter(0) }}
      >
        2026 · 创业第 1 天
      </div>
      <div
        className="headline"
        style={{
          position: 'absolute',
          top: 356,
          left: 60,
          width: 900,
          fontSize: 88,
          ...useEnter(3)
        }}
      >
        我注册了
        <br />
        <span style={{ color: colors.orange }}>一家网络科技公司</span>
      </div>
      <div
        className="subhead"
        style={{
          position: 'absolute',
          top: 792,
          left: 64,
          width: 720,
          ...useEnter(10)
        }}
      >
        没有团队，没有客户，
        <br />
        只有一张刚办下来的营业执照。
      </div>
      <div
        className="ring"
        style={{
          position: 'absolute',
          right: 34,
          top: 166,
          width: 188,
          height: 188,
          transform: `rotate(${frame / 3}deg)`
        }}
      >
        <div className="ring-inner" style={{ width: 138, height: 138, fontSize: 56 }}>
          01
        </div>
      </div>
      <Panel
        style={{
          position: 'absolute',
          left: 80,
          top: 1028,
          width: 626,
          padding: '34px 38px 30px',
          transform: 'rotate(-4deg)',
          ...useEnter(15)
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 20, letterSpacing: 4, color: colors.muted }}>
            营业执照 · 副本
          </span>
          <span style={{ fontSize: 20, color: colors.green }}>● 已登记</span>
        </div>
        <div style={{ marginTop: 24, fontSize: 36, fontWeight: 800 }}>
          网络科技公司
        </div>
        <div style={{ marginTop: 10, fontSize: 21, color: colors.muted }}>
          统一社会信用代码 · 略
        </div>
        <div
          style={{
            marginTop: 28,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <span style={{ fontSize: 21, color: colors.muted }}>状态：存续</span>
          <span
            className="stamp"
            style={{ fontSize: 28, letterSpacing: 4, padding: '6px 14px' }}
          >
            已注册
          </span>
        </div>
      </Panel>
    </SceneShell>
  )
}

export const RealityScene: FC = () => {
  return (
    <SceneShell index={1} accent={colors.red}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 300, left: 64, ...useEnter(0) }}
      >
        但是现实是
      </div>
      <div
        style={{
          position: 'absolute',
          top: 356,
          left: 60,
          display: 'flex',
          alignItems: 'center',
          gap: 22,
          ...useEnter(3)
        }}
      >
        <span className="headline" style={{ fontSize: 88 }}>
          公司开好了
        </span>
        <Check />
      </div>
      <div
        style={{
          position: 'absolute',
          top: 492,
          left: 64,
          display: 'flex',
          alignItems: 'flex-end',
          gap: 22,
          ...useEnter(8)
        }}
      >
        <span style={{ fontSize: 62, fontWeight: 800, color: colors.muted }}>客户</span>
        <span
          style={{
            fontFamily: '"Arial Black", sans-serif',
            fontSize: 286,
            lineHeight: 0.82,
            fontWeight: 900,
            color: colors.red,
            letterSpacing: -10,
            textShadow: '0 0 70px rgba(255,59,48,0.35)'
          }}
        >
          0
        </span>
      </div>
      <Panel
        style={{
          position: 'absolute',
          left: 70,
          top: 920,
          width: 940,
          height: 322,
          padding: '30px 34px',
          ...useEnter(15)
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 24, fontWeight: 800, letterSpacing: 2 }}>
            客户增长曲线
          </span>
          <span style={{ fontSize: 22, color: colors.muted }}>第 1 天 / 0 人</span>
        </div>
        <div style={{ position: 'absolute', left: 34, right: 34, bottom: 76, height: 1, background: colors.line }} />
        <div style={{ position: 'absolute', left: 34, right: 34, bottom: 112, height: 2, borderTop: `2px dashed ${colors.red}99` }} />
        {[0, 1, 2, 3, 4, 5].map((item) => (
          <span
            key={item}
            style={{
              position: 'absolute',
              left: 34 + item * 168,
              bottom: 106,
              width: 12,
              height: 12,
              borderRadius: '50%',
              background: colors.red,
              boxShadow: '0 0 14px rgba(255,59,48,0.8)'
            }}
          />
        ))}
        <div
          style={{
            position: 'absolute',
            left: 34,
            bottom: 26,
            fontSize: 20,
            letterSpacing: 3,
            color: colors.muted
          }}
        >
          0 · 0 · 0 · 0 · 0 · 0
        </div>
      </Panel>
    </SceneShell>
  )
}

const traits = [
  { label: '野心', color: colors.orange, width: 82 },
  { label: '执行力', color: colors.lime, width: 94 },
  { label: '坚持', color: colors.cyan, width: 76 }
]

export const TraitsScene: FC = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()

  return (
    <SceneShell index={2} accent={colors.lime}>
      <div
        className="headline"
        style={{ position: 'absolute', top: 300, left: 60, width: 900, fontSize: 74, ...useEnter(0) }}
      >
        我一直相信的
        <br />
        三样东西
      </div>
      {traits.map((trait, index) => {
        const delay = 8 + index * 7
        const fill = spring({
          frame: frame - delay - 6,
          fps,
          config: { damping: 22, stiffness: 70 }
        })
        return (
          <div
            key={trait.label}
            style={{
              position: 'absolute',
              left: 66,
              right: 66,
              top: 566 + index * 168,
              height: 138,
              ...rowEnter(frame, fps, delay)
            }}
          >
            <Panel style={{ height: '100%', padding: '22px 30px', position: 'relative', overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 26 }}>
                <span style={{ fontSize: 22, fontWeight: 800, color: trait.color, letterSpacing: 2 }}>
                  0{index + 1}
                </span>
                <span style={{ fontSize: 68, fontWeight: 900, letterSpacing: -1 }}>
                  {trait.label}
                </span>
                <span style={{ marginLeft: 'auto', fontSize: 24, color: colors.muted }}>
                  {trait.width}%
                </span>
              </div>
              <div style={{ position: 'absolute', left: 30, right: 30, bottom: 20, height: 6, borderRadius: 99, background: 'rgba(255,255,255,0.08)' }}>
                <div
                  style={{
                    width: `${trait.width * fill}%`,
                    height: '100%',
                    borderRadius: 99,
                    background: trait.color,
                    boxShadow: `0 0 18px ${trait.color}66`
                  }}
                />
              </div>
            </Panel>
          </div>
        )
      })}
      <div className="subhead" style={{ position: 'absolute', top: 1106, left: 66, ...useEnter(30) }}>
        这三样，一样都不能少。
      </div>
    </SceneShell>
  )
}

export const DropActScene: FC = () => {
  return (
    <SceneShell index={3} accent={colors.orange}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(118deg, transparent 28%, rgba(255,92,53,0.13) 28.2%, rgba(255,92,53,0.13) 29%, transparent 29.2%), linear-gradient(62deg, transparent 65%, rgba(255,255,255,0.05) 65.2%, rgba(255,255,255,0.05) 66%, transparent 66.2%)'
        }}
      />
      <div
        className="kicker"
        style={{ position: 'absolute', top: 300, left: 64, ...useEnter(0) }}
      >
        所以
      </div>
      <div
        style={{
          position: 'absolute',
          top: 350,
          left: 52,
          fontFamily: '"Arial Black", "Microsoft YaHei", sans-serif',
          fontSize: 218,
          lineHeight: 1,
          fontWeight: 900,
          letterSpacing: -12,
          ...useEnter(4)
        }}
      >
        我不<span style={{ color: colors.orange }}>装了</span>
      </div>
      <div
        style={{
          position: 'absolute',
          top: 596,
          left: 76,
          width: 760,
          height: 16,
          background: colors.orange,
          transform: 'skewX(-18deg)',
          boxShadow: '0 0 30px rgba(255,92,53,0.45)',
          ...useEnter(12)
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: 212,
          right: 74,
          padding: '10px 22px',
          background: colors.amber,
          color: '#111',
          fontSize: 30,
          fontWeight: 900,
          letterSpacing: 6,
          transform: 'rotate(-7deg)',
          ...useEnter(10)
        }}
      >
        摊牌
      </div>
      <div className="subhead" style={{ position: 'absolute', top: 740, left: 66, fontSize: 38, ...useEnter(20) }}>
        装不下去了，直接说人话。
      </div>
    </SceneShell>
  )
}

export const AskHelpScene: FC = () => {
  return (
    <SceneShell index={4} accent={colors.cyan}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 286, left: 70, ...useEnter(0) }}
      >
        在线求建议
      </div>
      <Panel
        style={{
          position: 'absolute',
          top: 344,
          left: 68,
          width: 944,
          padding: '46px 54px 42px',
          borderColor: 'rgba(87,230,255,0.32)',
          ...useEnter(4)
        }}
      >
        <div style={{ fontSize: 68, fontWeight: 900, lineHeight: 1.18 }}>
          直接来求大家
          <br />
          给我<span style={{ color: colors.cyan }}>支支招</span>
        </div>
        <div style={{ marginTop: 34, display: 'flex', alignItems: 'center', gap: 16 }}>
          <span className="pill">💬 评论区见</span>
          <span className="pill">👀 真的会看</span>
          <span className="pill">🙏 先谢了</span>
        </div>
        <div
          style={{
            position: 'absolute',
            left: 82,
            bottom: -26,
            width: 52,
            height: 52,
            background: colors.panel,
            borderRight: '1px solid rgba(87,230,255,0.32)',
            borderBottom: '1px solid rgba(87,230,255,0.32)',
            transform: 'rotate(45deg)'
          }}
        />
      </Panel>
      <div
        style={{
          position: 'absolute',
          top: 842,
          left: 96,
          fontSize: 34,
          color: colors.muted,
          ...useEnter(16)
        }}
      >
        不管你是不是同行，都欢迎来聊两句。
      </div>
      {[
        { left: 80, top: 986, size: 190, rotate: -10, opacity: 0.09 },
        { left: 388, top: 1114, size: 130, rotate: 8, opacity: 0.06 },
        { left: 708, top: 952, size: 238, rotate: -5, opacity: 0.045 }
      ].map((mark) => (
        <span
          key={`${mark.left}-${mark.top}`}
          style={{
            position: 'absolute',
            left: mark.left,
            top: mark.top,
            fontFamily: '"Arial Black", sans-serif',
            fontSize: mark.size,
            lineHeight: 1,
            fontWeight: 900,
            color: `rgba(87,230,255,${mark.opacity})`,
            transform: `rotate(${mark.rotate}deg)`
          }}
        >
          ?
        </span>
      ))}
    </SceneShell>
  )
}

const audience = [
  { emoji: '👀', label: '看笑话的', color: colors.amber },
  { emoji: '🚗', label: '想看我翻车的', color: colors.red },
  { emoji: '🏆', label: '想看我做成的', color: colors.lime }
]

export const AudienceScene: FC = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()

  return (
    <SceneShell index={5} accent={colors.amber}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 292, left: 64, ...useEnter(0) }}
      >
        留下来的三种人
      </div>
      {audience.map((item, index) => (
        <div
          key={item.label}
          style={{
            position: 'absolute',
            left: 66,
            right: 66,
            top: 358 + index * 166,
            height: 138,
            ...rowEnter(frame, fps, 4 + index * 6)
          }}
        >
          <Panel style={{ height: '100%', display: 'flex', alignItems: 'center', gap: 26, padding: '0 30px' }}>
            <EmojiTile emoji={item.emoji} color={item.color} />
            <span style={{ fontSize: 54, fontWeight: 900 }}>{item.label}</span>
            <span style={{ marginLeft: 'auto', fontSize: 24, color: item.color, fontWeight: 800 }}>
              0{index + 1}
            </span>
          </Panel>
        </div>
      ))}
      <div
        style={{
          position: 'absolute',
          top: 892,
          left: 64,
          fontSize: 118,
          lineHeight: 1,
          fontWeight: 900,
          color: colors.lime,
          letterSpacing: -4,
          textShadow: '0 0 60px rgba(198,255,61,0.22)',
          ...useEnter(26)
        }}
      >
        都留下来
      </div>
      <div className="subhead" style={{ position: 'absolute', top: 1066, left: 68, ...useEnter(32) }}>
        一个都别走，见证一家公司从 0 开始。
      </div>
    </SceneShell>
  )
}

export const CommentScene: FC = () => {
  const frame = useCurrentFrame()
  const cursor = Math.floor(frame / 14) % 2 === 0

  return (
    <SceneShell index={6} accent={colors.cyan}>
      <div
        className="headline"
        style={{ position: 'absolute', top: 300, left: 60, fontSize: 96, ...useEnter(0) }}
      >
        评论区告诉我
      </div>
      <div className="subhead" style={{ position: 'absolute', top: 434, left: 64, ...useEnter(5) }}>
        你的一句话，可能就是下一步。
      </div>
      <Panel
        style={{
          position: 'absolute',
          top: 590,
          left: 68,
          right: 68,
          padding: '34px 34px 28px',
          ...useEnter(10)
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 22 }}>
          <span
            style={{
              width: 78,
              height: 78,
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'linear-gradient(145deg,#FF5C35,#FFB020)',
              color: '#111',
              fontSize: 30,
              fontWeight: 900,
              flex: 'none'
            }}
          >
            你
          </span>
          <div
            style={{
              flex: 1,
              height: 96,
              borderRadius: 18,
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              alignItems: 'center',
              padding: '0 26px',
              fontSize: 32,
              color: 'rgba(246,243,236,0.55)'
            }}
          >
            第一步你会做什么？
            <span
              style={{
                width: 3,
                height: 38,
                marginLeft: 6,
                background: colors.cyan,
                opacity: cursor ? 1 : 0
              }}
            />
          </div>
          <span
            style={{
              padding: '24px 30px',
              borderRadius: 16,
              background: colors.orange,
              color: '#111',
              fontSize: 26,
              fontWeight: 900,
              flex: 'none'
            }}
          >
            发送
          </span>
        </div>
        <div style={{ marginTop: 26, display: 'flex', gap: 30, fontSize: 22, color: colors.muted }}>
          <span>💬 说点真话</span>
          <span>❤️ 点个赞</span>
          <span>⭐ 收藏追更</span>
        </div>
      </Panel>
      <div
        style={{
          position: 'absolute',
          top: 900,
          left: 92,
          fontSize: 28,
          letterSpacing: 3,
          color: 'rgba(246,243,236,0.35)',
          ...useEnter(20)
        }}
      >
        我会一条一条看。
      </div>
    </SceneShell>
  )
}

export const QuestionScene: FC = () => {
  return (
    <SceneShell index={7} accent={colors.lime}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 292, left: 64, ...useEnter(0) }}
      >
        如果这家公司是你们开的
      </div>
      <div
        style={{
          position: 'absolute',
          top: 356,
          left: 60,
          fontFamily: '"Arial Black", "Microsoft YaHei", sans-serif',
          fontSize: 120,
          lineHeight: 1.08,
          fontWeight: 900,
          letterSpacing: -5,
          ...useEnter(4)
        }}
      >
        第一步
        <br />
        你会做什么<span style={{ color: colors.lime }}>？</span>
      </div>
      <span
        style={{
          position: 'absolute',
          top: 452,
          right: 54,
          fontFamily: '"Arial Black", sans-serif',
          fontSize: 520,
          lineHeight: 1,
          fontWeight: 900,
          color: 'rgba(255,255,255,0.045)',
          ...useEnter(8)
        }}
      >
        ?
      </span>
      <Panel
        style={{
          position: 'absolute',
          top: 850,
          left: 68,
          right: 68,
          padding: '30px 32px',
          ...useEnter(14)
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ fontSize: 26, color: colors.muted, flex: 'none' }}>写评论</span>
          <div
            style={{
              flex: 1,
              height: 88,
              borderRadius: 16,
              border: '1px dashed rgba(255,255,255,0.18)',
              background: 'rgba(255,255,255,0.035)',
              display: 'flex',
              alignItems: 'center',
              padding: '0 24px',
              fontSize: 28,
              color: 'rgba(246,243,236,0.42)'
            }}
          >
            别客气，往狠了说。
          </div>
          <span
            style={{
              width: 88,
              height: 88,
              borderRadius: 16,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: colors.lime,
              color: '#111',
              fontSize: 40,
              fontWeight: 900,
              flex: 'none'
            }}
          >
            →
          </span>
        </div>
      </Panel>
      <div className="subhead" style={{ position: 'absolute', top: 1050, left: 72, ...useEnter(22) }}>
        认真回答的人，我都会记住。
      </div>
    </SceneShell>
  )
}

export const ExecuteScene: FC = () => {
  const items = [
    { label: '从评论区挑几条', done: true },
    { label: '拆成能执行的步骤', done: true },
    { label: '下条视频汇报结果', done: false }
  ]

  return (
    <SceneShell index={8} accent={colors.orange}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 292, left: 64, ...useEnter(0) }}
      >
        我会在里面挑几条
      </div>
      <div
        style={{
          position: 'absolute',
          top: 346,
          left: 56,
          fontFamily: '"Arial Black", "Microsoft YaHei", sans-serif',
          fontSize: 168,
          lineHeight: 1,
          fontWeight: 900,
          letterSpacing: -8,
          ...useEnter(3)
        }}
      >
        就<span style={{ color: colors.orange }}>去干</span>
      </div>
      <Panel
        style={{
          position: 'absolute',
          top: 620,
          left: 68,
          right: 68,
          padding: '34px 36px',
          ...useEnter(9)
        }}
      >
        {items.map((item, index) => (
          <div
            key={item.label}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 24,
              padding: '20px 0',
              borderBottom: index < items.length - 1 ? '1px solid rgba(255,255,255,0.07)' : undefined
            }}
          >
            {item.done ? (
              <Check size={50} color={colors.green} />
            ) : (
              <span
                style={{
                  width: 50,
                  height: 50,
                  borderRadius: '50%',
                  border: '2px solid rgba(255,255,255,0.24)',
                  flex: 'none'
                }}
              />
            )}
            <span
              style={{
                fontSize: 42,
                fontWeight: 700,
                color: item.done ? colors.text : 'rgba(246,243,236,0.46)'
              }}
            >
              {item.label}
            </span>
            <span style={{ marginLeft: 'auto', fontSize: 22, color: colors.muted, letterSpacing: 2 }}>
              {String(index + 1).padStart(2, '0')}
            </span>
          </div>
        ))}
        <span className="stamp" style={{ position: 'absolute', right: 34, bottom: -30, background: 'rgba(19,21,28,0.92)' }}>
          开干
        </span>
      </Panel>
      <div className="subhead" style={{ position: 'absolute', top: 1088, left: 70, fontSize: 34, ...useEnter(18) }}>
        不是说说而已。
      </div>
    </SceneShell>
  )
}

export const OutroScene: FC = () => {
  const frame = useCurrentFrame()

  return (
    <SceneShell index={9} accent={colors.lime}>
      <div
        className="kicker"
        style={{ position: 'absolute', top: 292, left: 64, ...useEnter(0) }}
      >
        以后下条视频
      </div>
      <div
        style={{
          position: 'absolute',
          top: 350,
          left: 58,
          fontFamily: '"Arial Black", "Microsoft YaHei", sans-serif',
          fontSize: 156,
          lineHeight: 1.02,
          fontWeight: 900,
          letterSpacing: -6,
          ...useEnter(3)
        }}
      >
        给大家
        <br />
        <span style={{ color: colors.lime }}>汇报工作</span>
      </div>
      <div className="subhead" style={{ position: 'absolute', top: 760, left: 64, fontSize: 34, ...useEnter(12) }}>
        进度、踩坑、结果，全都摊开讲。
      </div>
      <div
        style={{
          position: 'absolute',
          top: 920,
          left: 64,
          display: 'flex',
          alignItems: 'center',
          gap: 22,
          ...useEnter(18)
        }}
      >
        <span
          style={{
            padding: '26px 44px',
            borderRadius: 999,
            background: colors.lime,
            color: '#101208',
            fontSize: 34,
            fontWeight: 900,
            letterSpacing: 2,
            boxShadow: '0 18px 50px rgba(198,255,61,0.24)'
          }}
        >
          关注追更 →
        </span>
        <span style={{ fontSize: 24, color: colors.muted }}>下条视频见</span>
      </div>
      <Panel
        style={{
          position: 'absolute',
          top: 1110,
          left: 68,
          right: 68,
          padding: '26px 30px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          ...useEnter(24)
        }}
      >
        <span style={{ fontSize: 24, letterSpacing: 3, color: colors.muted }}>创业实录 · DAY 01</span>
        <div style={{ display: 'flex', gap: 16 }}>
          {[0, 1, 2, 3, 4].map((item) => (
            <span
              key={item}
              style={{
                width: 12,
                height: 12 + item * 9,
                borderRadius: 4,
                background: item === 4 ? colors.orange : 'rgba(255,255,255,0.18)',
                opacity: 0.55 + Math.sin(frame / 10 + item) * 0.2
              }}
            />
          ))}
        </div>
      </Panel>
    </SceneShell>
  )
}
