import {
  effect,
  defineCodeEffect,
  numberParam,
  conditions,
  targets,
  EffectTrigger as T,
  defineEffectState,
  ops,
  values,
  stageDelta,
  BaseStatLevelMark,
  type EffectModuleContext as Content,
  type EffectFrame as Frame,
} from '@arcadia-eternity/content-sdk'
import { stats, active, gain, spend, hooks, prototype } from './hooks'

// Thresholds count damage after mitigation, including overkill. Drains still use HP loss.
function skillDamage(ctx: Frame<T.SkillUseEnd>) {
  return ctx.parent.damageSummary?.hits.reduce((sum, hit) => sum + hit.dealtDamage, 0) ?? 0
}

// Requery after each operation. A sandboxed pet.marks array can still represent the pre-hit membership.
function boosts(ctx: Frame) {
  return ctx
    .read(targets.skillTargetMarks.all())
    .flatMap(m =>
      m.isActive && !m.isSuppressed && m.base instanceof BaseStatLevelMark && m.base.initialLevel > 0
        ? [{ stat: m.base.statType, amount: m.stack }]
        : [],
    )
}

function hookRelation(c: Content, operation: 'add' | 'consume' | 'check') {
  return { operation, target: 'self', markId: c.id('mark_yinggou') } as const
}
function despairRelation(c: Content) {
  return { operation: 'add', target: 'opponent', markId: c.id('mark_juewang') } as const
}

@effect({ id: 'hook-on-fear', sourceKind: 'skill' })
export class FearHook {
  static create(c: Content) {
    const fear = prototype(c, 'mark_kongju', false)
    const chance = numberParam({ default: 30, markId: fear.id, tags: ['skill_effect_probability'] })
    return defineCodeEffect({
      id: c.id('hook-on-fear'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      parameters: { chance },
      markRelations: [
        { operation: 'add', target: 'opponent', markId: fear.id, parameters: { probability: chance } },
        hookRelation(c, 'add'),
      ],
      when: conditions.all(conditions.selfUsesSkill, conditions.chance(chance)),
      apply(ctx) {
        const t = ctx.parent.actualTarget
        if (!t) return
        const prev = active(t, fear.id)
        ops.addMark(fear)(ctx, [t])
        if (
          !prev &&
          ctx.read(
            targets.skillTargetMarks
              .byMarkId(fear.id)
              .where(m => m.isActive && !m.isSuppressed)
              .first(),
          )
        )
          gain(ctx, c, ctx.parent.pet, 1)
      },
    })
  }
}
@effect({ id: 'gain-3-to-5-hooks', sourceKind: 'skill' })
export class Generate {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('gain-3-to-5-hooks'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      markRelations: [hookRelation(c, 'add')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        gain(ctx, c, ctx.parent.pet, ctx.read(values.randomInt(3, 5)))
      },
    })
  }
}

const pending = defineEffectState({ id: 'expedition-phantom:pending-hooks', type: 'number', default: 0 })
@effect({ id: 'weight-bonus-hooks-per-100', sourceKind: 'skill' })
export class Fall {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('weight-bonus-hooks-per-100'),
      sourceKind: 'skill',
      triggers: [T.OnBeforeCalculateDamage, T.SkillUseEnd, T.TurnEnd],
      operations: ['modifyDamage'],
      markRelations: [hookRelation(c, 'add'), hookRelation(c, 'check')],
      apply(ctx) {
        if (ctx.trigger === T.OnBeforeCalculateDamage) Fall.damage(ctx, c)
        if (ctx.trigger === T.SkillUseEnd) Fall.count(ctx)
        if (ctx.trigger === T.TurnEnd) Fall.settle(ctx, c)
      },
    })
  }
  static damage(ctx: Frame<T.OnBeforeCalculateDamage>, c: Content) {
    const self = ctx.read(targets.ownerPet.first())
    if (self && conditions.selfUsesSkill(ctx) && ctx.parent.origin.trigger !== 'effect' && hooks(c, self) < 7)
      ops.modifyDamage({ percent: 0, delta: Math.floor(ctx.parent.target.stat.weight) })(ctx, [ctx.parent])
  }
  static count(ctx: Frame<T.SkillUseEnd>) {
    if (conditions.selfUsesSkill(ctx))
      ctx.ops.setEffectState(
        pending,
        ctx.getEffectState(pending) + Math.floor(skillDamage(ctx) / 100),
      )
  }
  static settle(ctx: Frame<T.TurnEnd>, c: Content) {
    const self = ctx.read(targets.ownerPet.first())
    if (self && ctx.getEffectState(pending)) {
      gain(ctx, c, self, ctx.getEffectState(pending))
      ctx.ops.setEffectState(pending, 0)
    }
  }
}
@effect({ id: 'steal-mirrored-boosts-per-hook', sourceKind: 'skill' })
export class Mirror {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('steal-mirrored-boosts-per-hook'),
      sourceKind: 'skill',
      triggers: [T.BeforeHit],
      operations: ['clearStatStages', 'changeStatStage'],
      markRelations: [hookRelation(c, 'consume')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet, actualTarget: t } = ctx.parent
        if (!t || hooks(c, pet) < 4) return
        const mirror = { atk: 'spa', spa: 'atk', def: 'spd', spd: 'def', spe: 'spe' } as const
        const pool = boosts(ctx)
        const paid = spend(ctx, c, pet, 4)
        for (let i = 0; i < paid && pool.length; i++) {
          const [{ stat, amount }] = pool.splice(ctx.read(values.randomInt(0, pool.length - 1)), 1)
          ops.clearStatStages({ strategy: 'positive', stats: [stat] })(ctx, [t])
          if (!boosts(ctx).some(left => left.stat === stat))
            ops.changeStatStage(mirror[stat], stageDelta(amount))(ctx, [pet])
        }
      },
    })
  }
}

@effect({ id: 'trap-next-entry-per-hook', sourceKind: 'skill' })
export class Trap {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('trap-next-entry-per-hook'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      markRelations: [
        hookRelation(c, 'check'),
        { operation: 'add', target: 'self', markId: c.id('mark_anyingzhuizong') },
      ],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet } = ctx.parent
        const stack = hooks(c, pet)
        if (stack) ops.addMark(prototype(c, 'mark_anyingzhuizong'), { stack })(ctx, [pet])
      },
    })
  }
}

@effect({ id: 'despair-per-hook', sourceKind: 'skill' })
export class Despair {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('despair-per-hook'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      markRelations: [hookRelation(c, 'consume'), despairRelation(c)],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet, actualTarget: t } = ctx.parent
        if (!t) return
        const duration = spend(ctx, c, pet, 5)
        if (duration) ops.addMark(prototype(c, 'mark_juewang'), { duration })(ctx, [t])
      },
    })
  }
}

@effect({ id: 'pay-half-lower-all', sourceKind: 'skill' })
export class Sacrifice {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('pay-half-lower-all'),
      sourceKind: 'skill',
      triggers: [T.BeforeHit],
      operations: ['changeStatStage'],
      markRelations: [hookRelation(c, 'add')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet, actualTarget: t } = ctx.parent
        if (!t) return
        const before = pet.currentHp
        targets.ownerPet.property('currentHp').apply(ops.add(-Math.min(500, Math.floor(before / 2))))(ctx)
        for (const stat of stats) ops.changeStatStage(stat, -1)(ctx, [t])
        gain(ctx, c, pet, Math.floor((before - pet.currentHp) / 100))
      },
    })
  }
}

@effect({ id: 'gain-hooks-per-knockout', sourceKind: 'skill' })
export class Fallen {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('gain-hooks-per-knockout'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      markRelations: [hookRelation(c, 'add')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const players = [ctx.parent.origin, ctx.read(targets.opponentPlayer.first())]
        const lost = players.reduce((sum, p) => sum + (p?.team.filter(m => !m.isAlive).length ?? 0), 0)
        gain(ctx, c, ctx.parent.pet, Math.min(8, 2 + lost))
      },
    })
  }
}

@effect({ id: 'exhaust-per-hook', sourceKind: 'skill' })
export class Exhaust {
  static create(c: Content) {
    const exhaust = prototype(c, 'mark_lijie', false)
    const chance = numberParam({ default: 10, markId: exhaust.id, tags: ['skill_effect_probability'] })
    return defineCodeEffect({
      id: c.id('exhaust-per-hook'),
      sourceKind: 'skill',
      triggers: [T.OnHit],
      parameters: { chance },
      markRelations: [
        hookRelation(c, 'consume'),
        { operation: 'add', target: 'opponent', markId: exhaust.id, parameters: { probability: chance } },
      ],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet, actualTarget: t } = ctx.parent
        if (!t) return
        const paid = spend(ctx, c, pet, 10)
        if (paid && conditions.chance(ctx.read(chance) * paid)(ctx)) ops.addMark(exhaust, { duration: 1 })(ctx, [t])
      },
    })
  }
}

@effect({ id: 'boost-if-over-240', sourceKind: 'skill' })
export class Verdict {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('boost-if-over-240'),
      sourceKind: 'skill',
      triggers: [T.SkillUseEnd],
      operations: ['changeStatStage'],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        if (skillDamage(ctx) > 240)
          for (const stat of ['atk', 'def', 'spd'] as const) ops.changeStatStage(stat, 1)(ctx, [ctx.parent.pet])
      },
    })
  }
}

@effect({ id: 'lost-hp-bonus-hook-drain', sourceKind: 'skill' })
export class Spear {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('lost-hp-bonus-hook-drain'),
      sourceKind: 'skill',
      triggers: [T.OnBeforeCalculateDamage, T.SkillUseEnd],
      operations: ['modifyDamage', 'setDamageThreshold', 'heal'],
      markRelations: [hookRelation(c, 'check')],
      apply(ctx) {
        if (ctx.trigger === T.OnBeforeCalculateDamage) Spear.damage(ctx)
        if (ctx.trigger === T.SkillUseEnd) Spear.recover(ctx, c)
      },
    })
  }
  static damage(ctx: Frame<T.OnBeforeCalculateDamage>) {
    const self = ctx.read(targets.ownerPet.first())
    if (!self || !conditions.selfUsesSkill(ctx) || ctx.parent.origin.trigger === 'effect') return
    ops.setDamageThreshold({ max: 603 })(ctx, [ctx.parent])
    ops.modifyDamage({ percent: 0, delta: Math.floor((self.stat.maxHp - self.currentHp) / 2) })(ctx, [ctx.parent])
  }
  static recover(ctx: Frame<T.SkillUseEnd>, c: Content) {
    if (!conditions.selfUsesSkill(ctx)) return
    const pet = ctx.parent.pet
    const amount = Math.floor((hooks(c, pet) * (ctx.parent.damageSummary?.totalHpLoss ?? 0)) / 20)
    if (amount > 0) ops.heal(amount)(ctx, [pet])
  }
}
@effect({ id: 'strike-per-hook', sourceKind: 'skill' })
export class MultiHit {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('strike-per-hook'),
      sourceKind: 'skill',
      triggers: [T.BeforeMultiHit],
      operations: ['addMultihitResult'],
      markRelations: [hookRelation(c, 'consume')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const hits = spend(ctx, c, ctx.parent.pet, 7)
        if (hits > 1) ops.addMultihitResult(([0, 0, 1, 2, 3, 4, 5, 6] as const)[hits])(ctx, [ctx.parent])
      },
    })
  }
}

@effect({ id: 'clear-boosts-and-inflict-despair', sourceKind: 'skill' })
export class Dispel {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('clear-boosts-and-inflict-despair'),
      sourceKind: 'skill',
      triggers: [T.BeforeHit],
      operations: ['clearStatStages'],
      markRelations: [despairRelation(c)],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const t = ctx.parent.actualTarget
        if (!t) return
        ops.clearStatStages({ strategy: 'positive' })(ctx, [t])
        ops.addMark(prototype(c, 'mark_juewang'), { duration: 4 })(ctx, [t])
      },
    })
  }
}

@effect({ id: 'weaken-per-hook-pair', sourceKind: 'skill' })
export class Weaken {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('weaken-per-hook-pair'),
      sourceKind: 'skill',
      triggers: [T.BeforeHit],
      operations: ['changeStatStage'],
      markRelations: [hookRelation(c, 'consume')],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        const { pet, actualTarget: t } = ctx.parent
        if (!t) return
        const count = Math.floor(hooks(c, pet) / 2)
        for (let i = 0; i < count; i++) {
          const stat = stats[ctx.read(values.randomInt(0, stats.length - 1))]
          const level = () =>
            ctx
              .read(targets.skillTargetMarks.all())
              .reduce(
                (n, m) =>
                  m.isActive && m.base instanceof BaseStatLevelMark && m.base.statType === stat
                    ? n + m.stack * Math.sign(m.base.initialLevel)
                    : n,
                0,
              )
          const before = level()
          ops.changeStatStage(stat, -1)(ctx, [t])
          if (level() < before) spend(ctx, c, pet, 1)
        }
      },
    })
  }
}

@effect({ id: 'minimum-200-direct-damage', sourceKind: 'skill' })
export class Minimum {
  static create(c: Content) {
    return defineCodeEffect({
      id: c.id('minimum-200-direct-damage'),
      sourceKind: 'skill',
      triggers: [T.OnBeforeCalculateDamage],
      operations: ['setDamageThreshold'],
      when: conditions.selfUsesSkill,
      apply(ctx) {
        if (ctx.parent.origin.trigger !== 'effect') ops.setDamageThreshold({ min: 200 })(ctx, [ctx.parent])
      },
    })
  }
}
