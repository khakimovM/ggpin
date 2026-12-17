/** Site.dc.html "qanday sotib olinadi": numbered cards; a step with no title is its text alone. */
export function StepCards({ steps }: { steps: readonly { title?: string; text: string }[] }) {
  return (
    <ol className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-4 p-0">
      {steps.map((step, index) => (
        <li
          key={step.text}
          className="flex gap-4 rounded-3xl border border-border bg-card p-[22px]"
        >
          <span className="font-display text-[26px] leading-none font-bold text-primary">
            {index + 1}
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            {step.title === undefined ? null : (
              <h3 className="m-0 text-[17px] leading-[22px] font-extrabold">{step.title}</h3>
            )}
            <span className="text-[15px] leading-[22px] font-medium text-foreground-secondary">
              {step.text}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
