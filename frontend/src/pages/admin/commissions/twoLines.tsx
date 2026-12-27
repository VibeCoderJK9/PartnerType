/** A name with a smaller line under it, as the tables here show people and companies. */
export const twoLines = (first: string, second?: string | null) => (
  <>
    <div className="cell-primary">{first}</div>
    {second ? <div className="text-xs text-tertiary">{second}</div> : null}
  </>
);
