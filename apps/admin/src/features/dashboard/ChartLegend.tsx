import { CHART_BG, type ChartTone } from '@repo/ui';

/** A legend of line / area series: a short line key per name (dataviz: identity never by colour alone). */
export function ChartLegend({ items }: { items: readonly { label: string; tone: ChartTone }[] }) {
  return (
    <span className="flex flex-wrap gap-3 text-[11px] leading-[14px] font-bold text-foreground-secondary">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-[5px]">
          <span className={`h-[3px] w-2.5 rounded-[2px] ${CHART_BG[item.tone]}`} />
          {item.label}
        </span>
      ))}
    </span>
  );
}
