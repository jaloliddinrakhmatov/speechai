"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { DashboardSidebar, currentNavLabel } from "@/components/dashboard/sidebar";

const ORG_OPTIONAL_PATHS = ["/dashboard", "/dashboard/accept-invite"];

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, activeOrganization } = useAuth();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (status === "anonymous") {
      const search = typeof window !== "undefined" ? window.location.search : "";
      router.replace(`/login?next=${encodeURIComponent(`${pathname}${search}`)}`);
    }
  }, [status, router, pathname]);

  // Close the mobile drawer on navigation and on Escape.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  if (status !== "authenticated") {
    return (
      <ShellSkeleton
        label={status === "loading" ? "Loading your workspace…" : "Redirecting to sign in…"}
      />
    );
  }

  const requiresActiveOrg = !ORG_OPTIONAL_PATHS.includes(pathname);
  const pageTitle = currentNavLabel(pathname);
  const isSubPage = pathname.split("/").filter(Boolean).length > 2;

  return (
    <div className="lp-dark app-shell flex min-h-dvh text-white">
      {/* desktop sidebar */}
      <aside className="hidden w-[264px] shrink-0 lg:block">
        <div className="sticky top-0 h-dvh border-r border-white/[0.06] bg-[#08090f]/80 backdrop-blur-xl">
          <DashboardSidebar />
        </div>
      </aside>

      {/* mobile drawer — `inert` while closed so keyboard focus can't land in it */}
      <div
        className={`fixed inset-0 z-50 lg:hidden ${drawerOpen ? "" : "pointer-events-none"}`}
        inert={!drawerOpen}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
      >
        <div
          onClick={() => setDrawerOpen(false)}
          className={`absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300 ${
            drawerOpen ? "opacity-100" : "opacity-0"
          }`}
          aria-hidden
        />
        <aside
          className={`absolute left-0 top-0 h-full w-[264px] border-r border-white/10 bg-[#0a0b12] transition-transform duration-300 ${
            drawerOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <DashboardSidebar onNavigate={() => setDrawerOpen(false)} />
        </aside>
      </div>

      {/* main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-white/[0.06] bg-[#07080d]/70 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="grid h-9 w-9 place-items-center rounded-lg border border-white/10 text-white/70 transition-colors hover:bg-white/5 lg:hidden"
              aria-label="Open navigation"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path
                  d="M4 7h16M4 12h16M4 17h16"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden truncate text-white/40 sm:inline">
                {activeOrganization?.name ?? "SpeechAI"}
              </span>
              <span className="hidden text-white/20 sm:inline" aria-hidden>
                /
              </span>
              <span className="truncate font-medium text-white">{pageTitle}</span>
              {isSubPage ? (
                <>
                  <span className="text-white/20" aria-hidden>
                    /
                  </span>
                  <span className="truncate text-white/50">Details</span>
                </>
              ) : null}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/dashboard/agents"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-[13px] font-medium text-black transition-transform hover:-translate-y-px"
            >
              Test an agent
            </Link>
          </div>
        </header>

        <main className="flex-1 px-4 py-8 sm:px-6 lg:px-10">
          <div className="mx-auto w-full max-w-6xl">
            <div key={pathname} className="lp-fade-up">
              {!activeOrganization && requiresActiveOrg ? (
                <p className="text-sm text-white/55">
                  Select or create an organization on the{" "}
                  <Link href="/dashboard" className="text-white underline underline-offset-4">
                    overview
                  </Link>{" "}
                  page first.
                </p>
              ) : (
                children
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

/** Placeholder shell while the session resolves (no blank screen). */
function ShellSkeleton({ label }: { label: string }) {
  return (
    <div className="lp-dark app-shell flex min-h-dvh text-white">
      <aside
        className="hidden w-[264px] shrink-0 border-r border-white/[0.06] p-5 lg:block"
        aria-hidden
      >
        <div className="skeleton h-8 w-28" />
        <div className="skeleton mt-5 h-12 w-full rounded-xl" />
        <div className="mt-6 flex flex-col gap-2.5">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="skeleton h-7 w-full" />
          ))}
        </div>
      </aside>
      <main className="flex flex-1 flex-col px-4 py-8 sm:px-6 lg:px-10">
        <p className="sr-only" role="status">
          {label}
        </p>
        <div className="mx-auto w-full max-w-6xl" aria-hidden>
          <div className="skeleton h-9 w-64" />
          <div className="skeleton mt-3 h-4 w-96 max-w-full" />
          <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="skeleton h-36 rounded-2xl" />
            ))}
          </div>
          <div className="mt-6 grid gap-4 lg:grid-cols-5">
            <div className="skeleton h-72 rounded-2xl lg:col-span-3" />
            <div className="skeleton h-72 rounded-2xl lg:col-span-2" />
          </div>
        </div>
      </main>
    </div>
  );
}
