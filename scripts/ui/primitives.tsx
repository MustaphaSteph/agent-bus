// shadcn/ui New York button and tooltip, adapted for the Agent Bus theme.
// MIT (c) 2023 shadcn. See THIRD-PARTY.md.
import type { ComponentProps, ReactElement } from 'react';
import { Slot } from '@radix-ui/react-slot';
import * as Tooltip from '@radix-ui/react-tooltip';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const merge = extendTailwindMerge({prefix:'tw'});
export function cn(...values: ClassValue[]) {
  return merge(clsx(values));
}
const buttonVariants = cva(
  'bus-button tw:inline-flex tw:items-center tw:justify-center tw:gap-2 tw:rounded-md tw:font-medium tw:transition-colors tw:disabled:pointer-events-none tw:disabled:opacity-50',
  {
    variants:{
      variant:{ default:'bus-primary', outline:'bus-outline', ghost:'bus-ghost' },
      size:{default:'tw:min-h-9 tw:px-3',sm:'tw:min-h-8 tw:px-2',icon:'tw:size-9 tw:shrink-0'}
    },
    defaultVariants:{variant:'default',size:'default'}
  }
);
type ButtonProps = ComponentProps<'button'> & VariantProps<typeof buttonVariants> & {asChild?:boolean};
export function Button({asChild,variant,size,className,...props}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return <Comp type={asChild?undefined:'button'} data-slot="button" className={cn(buttonVariants({variant,size}),className)} {...props}/>;
}

export function Tip({label,children}:{label:string;children:ReactElement}) {
  return <Tooltip.Provider delayDuration={400}>
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} className="bus-tooltip">{label}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>;
}
