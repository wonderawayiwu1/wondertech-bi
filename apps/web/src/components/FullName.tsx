import React from 'react';

/**
 * A table / column name shown in full: never cut off with "…". Long snake_case names wrap onto the next line,
 * preferably after "_", "." or "-" (<wbr> break points, so copying the text still gives the exact name).
 */
export const FullName: React.FC<{ name: string; className?: string }> = ({ name, className }) => {
  const parts = String(name ?? '').split(/(?<=[_.\-])/);
  return (
    <span className={`min-w-0 [overflow-wrap:anywhere] ${className || ''}`} title={name}>
      {parts.map((p, i) => (
        <React.Fragment key={i}>
          {i > 0 && <wbr />}
          {p}
        </React.Fragment>
      ))}
    </span>
  );
};
