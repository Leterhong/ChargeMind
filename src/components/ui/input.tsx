import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn(
        "flex h-10 w-full rounded-xl border border-[#d9e3ef] bg-[#f8fafd] px-3.5 text-[13.5px] text-ink transition-[border-color,background-color,box-shadow] duration-150 placeholder:text-ink-muted hover:border-[#bccde2] hover:bg-surface focus:border-primary focus:bg-surface focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/10 disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        "flex min-h-[84px] w-full rounded-xl border border-[#d9e3ef] bg-[#f8fafd] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-ink transition-[border-color,background-color,box-shadow] duration-150 placeholder:text-ink-muted hover:border-[#bccde2] hover:bg-surface focus:border-primary focus:bg-surface focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/10 disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        "flex h-10 w-full rounded-xl border border-[#d9e3ef] bg-[#f8fafd] px-3 text-[13.5px] text-ink transition-[border-color,background-color,box-shadow] duration-150 hover:border-[#bccde2] hover:bg-surface focus:border-primary focus:bg-surface focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/10 disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
      {...props}
    />
  ),
);
Select.displayName = "Select";
