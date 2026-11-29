import { Route, Routes } from "react-router-dom";
import { AppShell } from "./AppShell";

export function AppRoutes() {
  return (
    <Routes>
      {/* Single splat keeps AppShell mounted across in-app navigations.
          `/` is the entry route: the shell opens the first menu page the role can see. */}
      <Route path="/*" element={<AppShell />} />
    </Routes>
  );
}
