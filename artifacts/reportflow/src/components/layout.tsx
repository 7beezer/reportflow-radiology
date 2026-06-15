import { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  FileText,
  FilePlus,
  LayoutTemplate,
  Settings,
  Activity
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useHealthCheck } from "@workspace/api-client-react";
import { isTauri } from "@/lib/backend";
import { WhisperBanner } from "./whisper-banner";

export function Sidebar() {
  const [location] = useLocation();
  const { data: health } = useHealthCheck();
  const systemOk = isTauri() ? true : health?.status === "ok";

  const navigation = [
    { name: "Dashboard", href: "/", icon: LayoutDashboard },
    { name: "Reports", href: "/reports", icon: FileText },
    { name: "New Report", href: "/reports/new", icon: FilePlus },
    { name: "Templates", href: "/templates", icon: LayoutTemplate },
    { name: "Settings", href: "/settings", icon: Settings },
  ];

  return (
    <div className="hidden lg:flex w-64 flex-col fixed inset-y-0 z-50 bg-card border-r">
      <div className="flex items-center h-16 px-6 border-b shrink-0">
        <div className="w-8 h-8 rounded bg-primary flex items-center justify-center mr-3 text-primary-foreground font-bold text-lg leading-none">
          RF
        </div>
        <span className="font-semibold text-lg tracking-tight">ReportFlow</span>
      </div>
      <div className="flex-1 flex flex-col pt-6 pb-4 overflow-y-auto px-4">
        <nav className="flex-1 space-y-1">
          {navigation.map((item) => {
            const isActive = location === item.href || (item.href !== "/" && location.startsWith(item.href));
            const Icon = item.icon;
            return (
              <Link
                key={item.name}
                href={item.href}
                className={cn(
                  "flex items-center px-3 py-2 text-sm font-medium rounded-md transition-colors",
                  isActive
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Icon className={cn("mr-3 h-5 w-5 flex-shrink-0", isActive ? "text-primary" : "text-muted-foreground")} />
                {item.name}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto pt-4 border-t border-border flex items-center px-3 py-2 text-sm text-muted-foreground">
          <Activity className="h-4 w-4 mr-2" />
          <span className="flex-1">System Status</span>
          <span className={cn("w-2 h-2 rounded-full", systemOk ? "bg-green-500" : "bg-yellow-500")} />
        </div>
      </div>
    </div>
  );
}

export function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="h-screen overflow-hidden bg-background flex">
      <Sidebar />
      <main className="lg:pl-64 flex-1 h-screen overflow-y-auto overscroll-y-contain min-w-0">
        <WhisperBanner />
        {children}
      </main>
    </div>
  );
}
