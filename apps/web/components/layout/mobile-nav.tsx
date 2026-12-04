"use client";

import { useLayoutEffect, useState } from "react";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Brand } from "@/components/layout/brand";
import { NavLinks } from "@/components/layout/nav";

export function MobileNav() {
  const [open, setOpen] = useState(false);

  // Reset transient open state if this tree is hidden by <Activity>.
  useLayoutEffect(() => () => setOpen(false), []);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation">
          <Menu />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="border-r border-sidebar-border bg-sidebar p-4">
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SheetDescription className="sr-only">Main navigation for ProRez</SheetDescription>
        <div className="border-b border-sidebar-border/80 pb-3.5">
          <Brand />
        </div>
        <div className="flex-1 overflow-y-auto pt-3">
          <NavLinks onNavigate={() => setOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
