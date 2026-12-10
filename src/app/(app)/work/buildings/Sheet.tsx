"use client";

// A RIGHT-SIDE SHEET, built here because the repo has no Sheet primitive.
//
// WHY NOT src/components/ui/dialog.tsx AS-IS. DialogContent pins itself to the centre with
// `top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2`; a className cannot un-set a translate that
// is already applied, so overriding it produces a panel that is half off-screen. This composes the
// same base-ui primitives directly instead, which also keeps the change inside this feature rather
// than editing a shared component every page depends on.
//
// WHY A SHEET AT ALL. The row panel holds details AND a growing outreach history, which is too
// much for a centred modal on a phone — and the register itself stays visible beside it on a
// laptop, so logging a call does not lose the viewer's place in the list.

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

export function Sheet({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="sheet" {...props} />;
}

export function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & { showCloseButton?: boolean }) {
  const t = useT();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="sheet-overlay"
        className="fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
      />
      <DialogPrimitive.Popup
        data-slot="sheet-content"
        className={cn(
          // Full width on a phone, a fixed column from `sm` up. `overflow-y-auto` on the popup
          // itself rather than on an inner div, so a long history scrolls with the header in flow.
          "fixed inset-y-0 right-0 z-50 flex w-full max-w-full flex-col gap-4 overflow-y-auto bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-150 outline-none sm:max-w-md",
          "data-open:animate-in data-open:slide-in-from-right data-closed:animate-out data-closed:slide-out-to-right",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="sheet-close"
            render={<Button variant="ghost" className="absolute top-3 right-3" size="icon-sm" />}
          >
            <XIcon />
            <span className="sr-only">{t("Close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

export function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-2 pr-10", className)} {...props} />;
}

export function SheetTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-base leading-tight font-medium", className)}
      {...props}
    />
  );
}

export function SheetDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}
