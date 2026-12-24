import type { AiMissingOut, AiModelOut, ConfigOut } from '../api'

/** The AI overview panel's wording (#385): money and counts as the config page says them. */

export function usd(amount: number): string {
  return '$' + amount.toFixed(2)
}

/** A price per million tokens: whole dollars bare ("$2"), anything else to the cent. */
function perMillion(amount: number): string {
  return Number.isInteger(amount) ? '$' + String(amount) : usd(amount)
}

export function modelPrice(model: AiModelOut): string {
  if (model.input_usd_per_mtok === null || model.output_usd_per_mtok === null) return 'price unknown'
  return `${perMillion(model.input_usd_per_mtok)} in / ${perMillion(model.output_usd_per_mtok)} out per million tokens`
}

export function usageLine(usage: ConfigOut['ai_usage'], budgetUsd: number): string {
  const spent = `This month: ${usd(usage.month_spend_usd)} of ${usd(budgetUsd)}`
  if (usage.overviews_this_month === 0 || usage.average_usd === null) return `${spent}, no overviews yet.`
  const n = usage.overviews_this_month
  return `${spent}, ${n} ${n === 1 ? 'overview' : 'overviews'}, about ${usd(usage.average_usd)} each.`
}

export function missingLine(missing: AiMissingOut): string {
  const one = missing.count === 1
  return (
    `${missing.count} published ${one ? 'photo has' : 'photos have'} no overview. ` +
    `Writing ${one ? 'it' : 'them'} will cost about ${usd(missing.estimated_usd)}.`
  )
}

/** Those an overview cannot be written for until they are exported again; null when none. */
export function needsExportLine(missing: AiMissingOut): string | null {
  const n = missing.needs_export
  if (n === 0) return null
  const more = missing.count > 0 ? 'more ' : ''
  return `${n} ${more}published ${n === 1 ? 'photo needs' : 'photos need'} a new export before an overview can be written.`
}
