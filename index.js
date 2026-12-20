/**
 * Host face of the fork-graph bundle.
 *
 * The only Host state is the shared fold set: a volatile Config field that the
 * settings service persists in the profile patch, so every Client of this
 * Host sees the same folded nodes. The Client reads and writes it through the
 * settings Remote namespace named after this row (`fork-graph`).
 */
import z from '@deepseek-ai/schemastery'

export const inject = ['settings']

/** Folded node ids shared through the profile settings document. */
export const Config = z.object({
  collapsed: z.array(z.string()).default([]).volatile(),
})

/**
 * Keep the fold set out of the automatic settings page.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.settings.configure({ auto: false }), 'fork-graph: settings presentation')
}
