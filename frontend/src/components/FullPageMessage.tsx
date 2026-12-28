import type { ReactNode } from "react";

export function FullPageMessage({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <main className="page-message" role="status">
      <h1>{title}</h1>
      {children}
    </main>
  );
}
