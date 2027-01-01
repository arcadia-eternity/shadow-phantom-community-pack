import { skillMarkRelations } from '@arcadia-eternity/content-sdk'
import { readFile } from 'node:fs/promises'
import { prepareSandboxContent } from '@arcadia-eternity/battle/sandbox/effects'
import { resolveEnvironmentMechanics, resolveEnvironmentBattleOptions } from '@arcadia-eternity/const'
import assert from 'node:assert/strict'
import { SkillPhase, SwitchPetContext, SwitchPetPhase, TurnContext, UseSkillContext } from '@arcadia-eternity/battle/engine'
import { after, before, test } from 'node:test'
import {
  cancelled,
  EffectTrigger as T,
  nextTurn,
  prepareContentPack,
  setGlobalLogger,
} from '@arcadia-eternity/content-sdk/testing'

const ns = 'expedition-phantom:'
const skill = id => (id.startsWith('skill_') ? id : ns + 'skill_' + id)
const live = (pet, id) => pet.marks.find(m => m.isActive && m.baseId === id)
const mark = (pet, id) => live(pet, ns + 'mark_' + id)
const stage = (pet, id) => live(pet, 'stat_stage_' + id)?.stack ?? 0
let project, sandbox
before(
  async () => {
    project = await prepareContentPack(process.cwd(), { environmentId: 'baseline' })
    sandbox = await prepareSandboxContent(project.environment.sandbox, {
      skillParameters: project.effectiveRules.skillParameters,
    })
  },
  { timeout: 180000 },
)
after(async () => {
  sandbox?.dispose()
  await project?.dispose()
})
setGlobalLogger({ debug() {}, info() {}, warn() {}, error() {} })

const hooks = pet => mark(pet, 'yinggou')?.stack ?? 0
const loss = cast => cast.damageSummary.totalHpLoss
const fire = {
  name: '休罗斯',
  species: 'pet_xiuluosi',
  ability: 'mark_ability_yanhuo',
  emblem: 'mark_emblem_nuhuo',
  skills: ['skill_qili', 'skill_lizhua', 'skill_jiasu', 'skill_huoyan'],
}
const water = {
  name: '迪兰',
  species: 'pet_dilan',
  ability: 'mark_ability_zhongjie',
  emblem: 'mark_emblem_zhuiji',
  skills: ['skill_paida'],
}
const id = k => k.padEnd(21, '0')
async function arena(t, moves, count = 0, options = {}) {
  const players = project.defaultPlayers()
  const phantom = players[0].team[0]
  const pet = (key, template) => ({ ...phantom, ...template, id: id(key) })
  players[0].team = [pet('left', { skills: moves.map(skill) })]
  players[1].team = [pet('right', options.foe ?? fire)]
  if (options.bench) {
    players[0].team.push(pet('ally', fire))
    players[1].team.push(pet('reserve', options.reserve ?? water))
    if (options.battle?.format === 'doubles') players[0].team.reverse()
  }
  for (const p of players) project.assertTeam(p.team)
  const rules = project.effectiveRules
  const { individualValues, enhancement, allowFaintSwitch } = resolveEnvironmentMechanics(rules)
  const enhancementActive = enhancement.mode === 'active'
  const [first, second] = sandbox.content.parsePlayers(players, {
    individualValueMax: individualValues.max,
    enhancementActive,
  })
  sandbox.beginSession()
  const battle = sandbox.content.createBattle(first, second, {
    ...resolveEnvironmentBattleOptions(rules),
    opening: { pets: { [id('left')]: { marks: count ? [{ baseId: ns + 'mark_yinggou', stack: count }] : [] } } },
    ...options.battle,
    allowFaintSwitch,
    enhancementActive,
    matchups: rules.matchups,
    individualValueMax: individualValues.max,
    rngSeed: t.name,
    timerConfig: { enabled: false },
  })
  const errors = []
  battle.registerListener(e => {
    if (['ERROR', 'EFFECT_APPLY_FAIL'].includes(e.type)) errors.push(e)
  })
  const running = battle.startBattle().catch(cancelled)
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await battle.cleanup()
    await running
    assert.deepEqual(errors, [])
  }
  t.after(async () => {
    try {
      await close()
    } finally {
      sandbox.endSession()
    }
  })
  await battle.waitForInputReady()
  const { playerA: a, playerB: b } = battle
  const x = a.activePet,
    y = b.activePet
  for (const pet of [...a.team, ...b.team]) {
    pet.attributeSystem.updateBaseValue('maxHp', 10000)
    pet.currentHp = pet.stat.maxHp
  }
  let roll = 0.5
  battle.random = () => roll
  const casts = []
  const apply = battle.applyEffects.bind(battle)
  battle.applyEffects = (event, trigger, ...args) => {
    const result = apply(event, trigger, ...args)
    if (trigger === T.SkillUseEnd) casts.push(event)
    return result
  }
  async function turn(first, second, draw = 0.5) {
    roll = draw
    casts.length = 0
    const next = nextTurn(battle)
    for (const [player, id] of [
      [a, first],
      [b, second],
    ]) {
      player.currentRage = 100
      if (id === 'switch') {
        const pet = player.team.find(p => p !== player.activePet)
        assert.ok(battle.setSelection({ type: 'switch-pet', player: player.id, pet: pet.id }))
      } else if (id) {
        const move = player.activePet.skills.find(s => s.baseId === skill(id))
        assert.ok(move, id)
        assert.ok(
          battle.setSelection({ type: 'use-skill', player: player.id, skill: move.id, target: move.target }),
          id,
        )
      } else {
        player.setDisabledSelections(player.getAvailableSkills())
        assert.ok(battle.setSelection({ type: 'do-nothing', player: player.id }))
        player.setDisabledSelections([])
      }
    }
    await next
    assert.deepEqual(errors, [])
    return [a, b].map(p => casts.find(c => c.pet === p.activePet))
  }
  return { a, b, x, y, battle, turn, close, casts }
}

test('暗影之矛含影钩与损血附伤封顶603，按实际损血吸取，保留影钩', async t => {
  const { x, turn } = await arena(t, ['anyingzhimao'], 8)
  x.currentHp = 3000
  const [cast] = await turn('anyingzhimao')
  assert.equal(loss(cast), 603)
  assert.equal(x.currentHp, 3241)
  assert.equal(hooks(x), 8)
})
test('高闪避下镜像虹膜、邪宗护佑和恶念仍然命中', async t => {
  const moves = ['jingxianghongmo', 'xiezonghuyou', 'enian']
  const { y, turn } = await arena(t, moves, 9)
  y.attributeSystem.updateBaseValue('evasion', 80)
  for (const key of moves) assert.equal((await turn(key, null, 0.96))[0].landedHitCount, 1, key)
})
test('追踪由施术者持有，锁定施术时层数，只伤对方下一只', async t => {
  const { x, y, b, turn } = await arena(t, ['anyingzhuizong', 'jingxianghongmo'], 6, { bench: true })
  await turn('anyingzhuizong', 'skill_qili')
  assert.equal(mark(x, 'anyingzhuizong')?.stack, 6)
  assert.ok(!mark(y, 'anyingzhuizong'))
  await turn('jingxianghongmo')
  assert.equal(hooks(x), 2)
  await turn(null, 'switch')
  assert.equal(b.activePet.currentHp, 9700)
  assert.ok(!mark(x, 'anyingzhuizong'))
  const prior = y.currentHp
  await turn(null, 'switch')
  assert.equal(y.currentHp, prior)
})
test('极暗领域转交换入者，影钩留给原持有者，回场不重复加防', async t => {
  const { x, a, turn } = await arena(t, ['enian', 'liuzhu'], 4, { bench: true })
  x.currentHp = 5010
  const def = x.stat.def
  await turn('enian')
  assert.equal(x.stat.def, Math.floor(def * 1.15))
  const ally = a.team[1]
  const allyDef = ally.stat.def
  ally.currentHp = 4999
  await turn('switch')
  assert.equal(hooks(x), 9)
  assert.equal(hooks(ally), 0)
  assert.equal(x.stat.def, def)
  assert.equal(ally.stat.def, Math.floor(allyDef * 1.15))
  await turn('switch')
  assert.equal(x.stat.def, Math.floor(def * 1.15))
  assert.equal(ally.stat.def, allyDef)
  assert.equal(hooks(x), 9)
})
test('绝望笼罩无强化也施加四回合绝望，下一次强化反转', async t => {
  const { y, turn } = await arena(t, ['juewanglongzhao'])
  await turn('juewanglongzhao')
  assert.equal(mark(y, 'juewang')?.duration, 3)
  await turn(null, 'skill_qili')
  assert.equal(stage(y, 'atk_down'), 1)
  await turn()
  await turn()
  assert.ok(!mark(y, 'juewang'))
})
test('陨落只在不足七钩时附加体重，每满100点结算伤害在回合末加一钩', async t => {
  const { x, y, turn, battle } = await arena(t, ['yunluo'], 6)
  let atEnd
  const apply = battle.applyEffects.bind(battle)
  battle.applyEffects = (e, k, ...args) => {
    const v = apply(e, k, ...args)
    if (k === T.SkillUseEnd) atEnd = hooks(x)
    return v
  }
  y.attributeSystem.updateBaseValue('weight', 103.5)
  const [first] = await turn('yunluo')
  assert.equal(atEnd, 6)
  assert.equal(hooks(x), 6 + Math.floor(loss(first) / 100))
  const start = hooks(x)
  assert.ok(start >= 7)
  const [second] = await turn('yunluo')
  assert.equal(loss(first) - loss(second), 103 - (start - 6) * 10)
  assert.equal(hooks(x), start + Math.floor(loss(second) / 100))
})
test('镜像虹膜夺取多级强化并转换物攻至特攻，少于四钩不支付', async t => {
  const { x, y, turn } = await arena(t, ['jingxianghongmo'], 7)
  for (let i = 0; i < 2; i++) await turn(null, 'skill_qili')
  await turn('jingxianghongmo')
  assert.equal(stage(y, 'atk_up'), 0)
  assert.equal(stage(x, 'spa_up'), 2)
  assert.equal(hooks(x), 3)
  await turn(null, 'skill_qili')
  await turn('jingxianghongmo')
  assert.equal(stage(y, 'atk_up'), 1)
  assert.equal(hooks(x), 3)
})

test('暗影气息在30%界内恐惧成功才给钩，落空不触发', async t => {
  const { x, y, turn } = await arena(t, ['anyingqixi'])
  await turn('anyingqixi', null, 0.3)
  assert.ok(!live(y, 'mark_kongju'))
  assert.equal(hooks(x), 0)
  const [miss] = await turn('anyingqixi', null, 0.99)
  assert.equal(miss.landedHitCount, 0)
  await turn('anyingqixi', null, 0.29)
  assert.ok(live(y, 'mark_kongju'))
  assert.equal(hooks(x), 1)
})
test('影触免疫恐惧、力竭，逐击产钩并封顶16，对手自我强化不产钩', async t => {
  const { x, y, turn } = await arena(t, ['anyingqixi', 'anyingcichang', 'liuzhu', 'shenanqixing'], 16, {
    foe: { skills: [skill('liuzhu')] },
  })
  await turn('liuzhu', 'liuzhu')
  assert.equal(stage(x, 'atk_up'), 1)
  assert.equal(hooks(y), 0)
  await turn('anyingqixi', null, 0.2)
  assert.ok(!live(y, 'mark_kongju'))
  assert.equal(hooks(y), 1)
  await turn('anyingcichang', 'liuzhu')
  assert.equal(stage(y, 'atk_up'), 2)
  assert.equal(hooks(x), 6)
  await turn('shenanqixing')
  assert.equal(hooks(y), 8)
})
test('勾魂掠夺获得3至5枚，影钩上限16，暗影鞭挞在命中时降防', async t => {
  const { x, y, turn, battle } = await arena(t, ['gouhunlueduo', 'anyingbianta'], 9)
  const original = battle.randomInt.bind(battle)
  let draw = 3
  battle.randomInt = (min, max) => (min === 3 && max === 5 ? draw : original(min, max))
  await turn('gouhunlueduo')
  assert.equal(hooks(x), 12)
  draw = 5
  await turn('gouhunlueduo')
  assert.equal(hooks(x), 16)
  await turn('anyingbianta', null, 0.2)
  assert.equal(stage(y, 'def_down'), 0)
  const [hit] = await turn('anyingbianta', null, 0.19)
  assert.equal(stage(y, 'def_down'), 1)
  assert.ok(hit.damageSummary.hits[0].trace.some(m => m.kind === 'modifier' && m.after - m.before === 160))
})
test('影钩按受击前层数抵消攻击，影触在伤害后叠加，落空不产钩', async t => {
  const { x, turn } = await arena(t, ['liuzhu'], 2)
  const [, first] = await turn(null, 'skill_lizhua')
  assert.equal(hooks(x), 3)
  const [, second] = await turn(null, 'skill_lizhua')
  assert.equal(loss(first) - loss(second), 10)
  assert.equal(hooks(x), 4)
  x.attributeSystem.updateBaseValue('evasion', 90)
  await turn(null, 'skill_lizhua')
  assert.equal(hooks(x), 4)
})
test('邪宗护佑最多花五钩，禁疗到期后正常恢复', async t => {
  const { x, y, turn } = await arena(t, ['xiezonghuyou'], 7, {
    foe: {
      species: 'pet_wuda',
      name: '乌达',
      skills: ['skill_yinshui'],
      ability: 'mark_ability_xushui',
      emblem: 'mark_emblem_chaoshui',
    },
  })
  y.currentHp = 4000
  await turn('xiezonghuyou', 'skill_yinshui')
  assert.equal(hooks(x), 2)
  assert.equal(mark(y, 'juewang').duration, 4)
  for (let i = 0; i < 4; i++) await turn(null, 'skill_yinshui')
  assert.equal(y.currentHp, 4000)
  await turn(null, 'skill_yinshui')
  assert.equal(y.currentHp, 6500)
})
test('恶念只扣当前体力的一半，最多500，按每100整点给钩并降低五项能力', async t => {
  const { x, y, turn } = await arena(t, ['enian'])
  x.currentHp = 1599
  await turn('enian')
  assert.equal(x.currentHp, 1099)
  assert.equal(hooks(x), 5)
  x.currentHp = 799
  await turn('enian')
  assert.equal(x.currentHp, 400)
  assert.equal(hooks(x), 8)
  for (const key of ['atk', 'spa', 'def', 'spd', 'spe']) assert.equal(stage(y, key + '_down'), 2)
})
test('黑暗魂魄计入双方已阵亡的队员', async t => {
  const { a, b, x, turn } = await arena(t, ['heianhunpo'], 0, { bench: true })
  await turn('heianhunpo')
  assert.equal(hooks(x), 2)
  for (const p of [a, b]) {
    p.team[1].currentHp = 0
    p.team[1].isAlive = false
  }
  await turn('heianhunpo')
  assert.equal(hooks(x), 6)
})
test('暗影磁场先制抢在高速敌方前，十钩必定力竭，拦下一次行动', async t => {
  const { x, y, turn } = await arena(t, ['anyingcichang'], 12)
  y.attributeSystem.updateBaseValue('spe', 10000)
  const [cast, blocked] = await turn('anyingcichang', 'skill_qili', 0.9)
  assert.equal(cast.priority, 1)
  assert.equal(hooks(x), 2)
  assert.equal(blocked, undefined)
  await turn(null, 'skill_qili')
  assert.equal(stage(y, 'atk_up'), 1)
})
test('暗影裁决按结算伤害严格超过240才强化物攻与双防', async t => {
  const { x, y, turn } = await arena(t, ['anyingcaijue'])
  y.attributeSystem.updateBaseValue('def', 10000)
  const [low] = await turn('anyingcaijue')
  assert.ok(loss(low) < 240)
  assert.equal(stage(x, 'atk_up'), 0)
  y.attributeSystem.updateBaseValue('def', 10)
  const [high] = await turn('anyingcaijue')
  assert.ok(loss(high) > 240)
  for (const key of ['atk', 'def', 'spd']) assert.equal(stage(x, key + '_up'), 1)
  assert.equal(stage(x, 'spa_up'), 0)
})
test('神经衰竭按起始钩数的一半尝试，降至下限后不再扣钩', async t => {
  const { x, y, turn, battle } = await arena(t, ['shenjingshuaijie'], 16)
  const original = battle.randomInt.bind(battle)
  battle.randomInt = (min, max) => (min === 0 && max === 4 ? 0 : original(min, max))
  await turn('shenjingshuaijie')
  assert.equal(stage(y, 'atk_down'), 6)
  assert.equal(hooks(x), 10)
  await turn('shenjingshuaijie')
  assert.equal(hooks(x), 10)
})
test('神影必中，遇高防高闪避目标仍打200点', async t => {
  const { y, turn } = await arena(t, ['shenying'])
  for (const key of ['def', 'spd']) y.attributeSystem.updateBaseValue(key, 10000)
  y.attributeSystem.updateBaseValue('evasion', 100)
  const [hit] = await turn('shenying')
  assert.equal(loss(hit), 200)
})
for (const combined of [false, true]) {
  test('深谙七星消耗上限七钩，保留余钩，' + (combined ? '合并' : '分段') + '结算', async t => {
    const { x, turn } = await arena(t, ['shenanqixing'], 9, { battle: { combineMultihitPower: combined } })
    const [first] = await turn('shenanqixing')
    assert.equal(first.multihitResult, 7)
    assert.equal(first.damageSummary.hits.length, combined ? 1 : 7)
    assert.equal(hooks(x), 2)
    assert.equal((await turn('shenanqixing'))[0].multihitResult, 2)
    assert.equal(hooks(x), 0)
    assert.equal((await turn('shenanqixing'))[0].multihitResult, 1)
  })
}
test('密影在半血线以下提高15点闪避，恰好半血不生效', async t => {
  const { x, turn } = await arena(t, ['liuzhu'])
  x.currentHp = 4999
  const [, miss] = await turn(null, 'skill_lizhua', 0.9)
  assert.equal(miss.landedHitCount, 0)
  x.currentHp = 5000
  const [, hit] = await turn(null, 'skill_lizhua', 0.9)
  assert.equal(hit.landedHitCount, 1)
})
test('快照恢复后保留影钩、领域和追踪，七星消耗不会改变已锁定的追踪', async t => {
  const { battle, turn, close } = await arena(t, ['anyingzhuizong', 'shenanqixing'], 9)
  await turn('anyingzhuizong')
  await battle.waitForInputReady()
  delete battle.random
  delete battle.applyEffects
  const saved = JSON.parse(JSON.stringify(sandbox.content.snapshot(battle)))
  await close()
  const restored = sandbox.content.restore(saved)
  try {
    restored.random = () => 0.5
    const side = restored.playerA,
      pet = side.activePet
    side.currentRage = 100
    assert.ok(mark(pet, 'jianlingyu'))
    const move = pet.skills.find(s => s.baseId === skill('shenanqixing'))
    const use = new UseSkillContext(new TurnContext(restored), side, pet, move.target, move)
    assert.ok(restored.phaseManager.run(new SkillPhase(use)).success)
    assert.equal(hooks(pet), 2)
    assert.equal(mark(pet, 'anyingzhuizong').stack, 9)
  } finally {
    await restored.cleanup()
  }
})
test('图鉴列出技能实际生成、消耗和检查的印记', async () => {
  const zh = JSON.parse(await readFile('dist/presentation.json', 'utf8')).locales['zh-CN']
  for (const [key, row] of Object.entries(zh.skill)) {
    const ids = new Set([...row.description.matchAll(/<mark>([^<>]+)<\/mark>/g)].map(m => m[1]))
    for (const id of ids) assert.ok(sandbox.content.getMark(id), id)
    const related = skillMarkRelations(sandbox.content.getSkill(ns + key))
      .map(m => m.markId)
      .filter(id => !id.startsWith('stat_stage_'))
    assert.deepEqual(new Set(related), ids, key)
  }
})

test('己方换宠不触发追踪，虫系换入免伤并消耗追踪', async t => {
  const { x, turn, b } = await arena(t, ['anyingzhuizong'], 4, {
    bench: true,
    reserve: {
      name: '大眼独角',
      species: 'pet_dayandujiao',
      ability: 'mark_ability_dayandujiao',
      emblem: 'mark_emblem_dayandujiao',
      skills: ['skill_chongding'],
    },
  })
  await turn('anyingzhuizong')
  await turn('switch')
  assert.equal(mark(x, 'anyingzhuizong').stack, 4)
  await turn('switch')
  const incoming = b.team[1]
  assert.equal(incoming.element, 'Bug')
  await turn(null, 'switch')
  assert.equal(incoming.currentHp, 10000)
  assert.ok(!mark(x, 'anyingzhuizong'))
})
test('绝望笼罩清掉强化、保留弱化，落空时不清除', async t => {
  const { y, turn } = await arena(t, ['enian', 'juewanglongzhao'])
  await turn('enian')
  await turn(null, 'skill_qili')
  await turn(null, 'skill_qili')
  await turn('juewanglongzhao', null, 0.99)
  assert.equal(stage(y, 'atk_up'), 1)
  assert.ok(!mark(y, 'juewang'))
  await turn('juewanglongzhao')
  assert.equal(stage(y, 'atk_up'), 0)
  assert.equal(stage(y, 'spd_down'), 1)
  assert.equal(mark(y, 'juewang').duration, 3)
})
test('暗影气息被免疫时不额外获得影钩', async t => {
  const { x, y, turn } = await arena(t, ['anyingqixi'], 0, { foe: { skills: [skill('liuzhu')] } })
  await turn('anyingqixi', null, 0.1)
  assert.ok(!live(y, 'mark_kongju'))
  assert.equal(hooks(y), 1)
  assert.equal(hooks(x), 0)
})
const { data } = JSON.parse(await readFile('dist/content.json', 'utf8'))
for (const move of data.skills) {
  test('双打从副位出招，按实际目标结算 ' + move.id, async t => {
    const { a, b, battle, casts } = await arena(t, [move.id.slice(6)], 9, {
      bench: true,
      battle: { format: 'doubles' },
    })
    const [ally, caster] = a.team
    const [front, partner] = b.team
    assert.equal(a.activePet, ally)
    for (const [i, actor] of [caster, ally, front, partner].entries()) {
      actor.attributeSystem.updateBaseValue('spe', 1000 - i * 100)
      actor.currentRage = 100
    }
    for (const side of [a, b]) {
      for (const actor of [...side.activePets]) {
        const action = battle
          .getAvailableSelection(side.id)
          .find(opt => opt.actor === actor.id && opt.type === 'use-skill' && opt.skill === actor.skills[0].id)
        assert.ok(action, actor.name)
        assert.ok(battle.setSelection(action))
      }
    }
    await battle.waitForInputReady()
    const cast = casts.find(c => c.pet === caster)
    assert.equal(cast?.skill.baseId, ns + move.id)
    assert.equal(cast.actualTarget?.id, move.target === 'self' ? caster.id : front.id)
    assert.ok(cast.landedHitCount > 0)
    assert.equal(hooks(ally), 0)
    assert.equal(mark(partner, 'juewang'), undefined)
    if (move.id === 'skill_xiezonghuyou' || move.id === 'skill_juewanglongzhao') assert.ok(mark(front, 'juewang'))
    if (move.id === 'skill_shenanqixing') assert.equal(cast.multihitResult, 7)
    if (move.id === 'skill_anyingzhuizong') assert.equal(mark(caster, 'anyingzhuizong').stack, 9)
    if (move.id === 'skill_liuzhu') assert.equal(stage(caster, 'atk_up'), 1)
  })
}

test('暗影裁决首次出招击倒残血对手时按结算伤害强化', async t => {
  const { x, y, a, battle } = await arena(t, ['anyingcaijue'], 6, { bench: true })
  y.currentHp = 100
  y.attributeSystem.updateBaseValue('def', 10)
  a.currentRage = 100
  const move = x.skills.find(s => s.baseId === skill('anyingcaijue'))
  const use = new UseSkillContext(new TurnContext(battle), a, x, move.target, move)
  assert.ok(battle.phaseManager.run(new SkillPhase(use)).success)
  assert.ok(use.damageSummary.hits[0].dealtDamage > 240)
  assert.equal(loss(use), 100)
  for (const key of ['atk', 'def', 'spd']) assert.equal(stage(x, key + '_up'), 1)
})

test('影灵留在后排时，对手换宠仍结算追踪且只结算一次', async t => {
  const { x, b, turn } = await arena(t, ['anyingzhuizong'], 4, { bench: true })
  await turn('anyingzhuizong')
  await turn('switch')
  await turn(null, 'switch')
  assert.equal(b.activePet.currentHp, 9800)
  assert.ok(!mark(x, 'anyingzhuizong'))
})

test('暗影追踪直接击倒对手后，对方补位受到固伤', async t => {
  const { x, y, a, b, battle } = await arena(t, ['anyingzhuizong'], 4, { bench: true })
  y.currentHp = 1
  a.currentRage = 100
  const move = x.skills.find(s => s.baseId === skill('anyingzhuizong'))
  const use = new UseSkillContext(new TurnContext(battle), a, x, move.target, move)
  assert.ok(battle.phaseManager.run(new SkillPhase(use)).success)
  assert.ok(!y.isAlive)
  assert.equal(mark(x, 'anyingzhuizong')?.stack, 4)
  const change = new SwitchPetContext(battle, b, b.team[1], y)
  assert.ok(battle.phaseManager.run(new SwitchPetPhase(change)).success)
  assert.equal(b.activePet.currentHp, 9800)
  assert.ok(!mark(x, 'anyingzhuizong'))
})
