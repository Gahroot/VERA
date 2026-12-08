import SourcePreviewPage from "./stage/SourcePreviewPage";
/**
 * Routes (docs/APP_SHELL.md). Each page is the default export of `pages/<name>/index.tsx`,
 * lazy-loaded; detail routes come from `pages/<name>/routes.tsx` (`routes: RouteObject[]`,
 * relative to `/<name>`). A page that doesn't exist yet shows a placeholder naming its route.
 */
import { type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { createBrowserRouter, Navigate, Outlet, type RouteObject, useRouteError, isRouteErrorResponse, Link } from "react-router-dom";
import { AppShell } from "@/components/shell/app-shell";
import { Skeleton } from "@/components/ui/skeleton";

const PAGE_MODULES = import.meta.glob<{ default: ComponentType }>("./pages/*/index.tsx");
const ROUTE_MODULES = import.meta.glob<{ routes?: RouteObject[] }>("./pages/*/routes.tsx", { eager: true });

const PAGES = ["ask", "dashboards", "review", "records", "sources", "settings"] as const;

function Placeholder({ name }: Readonly<{ name: string }>) {
  return (
    <BoundaryCard title={`/${name} is on its way`}>
      <p className="m-0 text-sm text-muted-foreground">
        This page (<code>apps/web/src/pages/{name}/index.tsx</code>) hasn't been built yet.
      </p>
    </BoundaryCard>
  );
}

function pageElement(name: string): ReactNode {
  const loader = PAGE_MODULES[`./pages/${name}/index.tsx`];
  if (!loader) return <Placeholder name={name} />;
  const Page = lazy(loader);
  return <Page />;
}

function BoundaryCard({ title, children }: Readonly<{ title: string; children?: ReactNode }>) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6">
      <div className="surface-card grid w-[min(100%,34rem)] gap-3 rounded-[var(--radius-card)] p-6">
        <h1 className="m-0 text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function RouteLoading() {
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 p-6" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function RouteError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <AppShell>
      <BoundaryCard title={notFound ? "Page not found" : "Something went wrong"}>
        <p className="m-0 text-sm text-muted-foreground">{notFound ? "There's no page at this address." : error instanceof Error ? error.message : "This page couldn't load."}</p>
        <Link to="/ask" className="text-sm font-semibold text-primary hover:underline">
          Back to Ask VERA
        </Link>
      </BoundaryCard>
    </AppShell>
  );
}

function Root() {
  return (
    <AppShell>
      <Suspense fallback={<RouteLoading />}>
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

function pageRoutes(): RouteObject[] {
  return PAGES.map((name) => {
    const extra = ROUTE_MODULES[`./pages/${name}/routes.tsx`]?.routes ?? [];
    // One route for /ask and /ask/:id, so opening a conversation's address never remounts the page.
    if (name === "ask") return { path: "ask/:conversationId?", element: pageElement("ask") };
    return { path: name, children: [{ index: true, element: pageElement(name) }, ...extra] };
  });
}

export const router = createBrowserRouter([
  {
    path: "/",
    element: <Root />,
    errorElement: <RouteError />,
    children: [{ index: true, element: <Navigate to="/ask" replace /> }, ...pageRoutes(), { path: "demo-source", element: <SourcePreviewPage /> }, { path: "*", element: <BoundaryCard title="Page not found"><Link to="/ask" className="text-sm font-semibold text-primary hover:underline">Back to Ask VERA</Link></BoundaryCard> }],
  },
]);
