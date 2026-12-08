/** Detail routes under /records, registered by the shell's router. */
import { lazy } from "react";
import type { RouteObject } from "react-router-dom";

const PropertyDetail = lazy(() => import("./PropertyDetail"));
const TenantDetail = lazy(() => import("./TenantDetail"));
const LoanDetail = lazy(() => import("./LoanDetail"));
const DocumentDetail = lazy(() => import("./DocumentDetail"));

export const routes: RouteObject[] = [
  { path: "properties/:code", element: <PropertyDetail /> },
  { path: "tenants/:id", element: <TenantDetail /> },
  { path: "loans/:id", element: <LoanDetail /> },
  { path: "documents/:docId", element: <DocumentDetail /> },
];
