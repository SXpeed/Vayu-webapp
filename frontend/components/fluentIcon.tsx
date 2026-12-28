import { useId, type SVGProps } from 'react';

type Weight = 'thin' | 'light' | 'regular' | 'bold' | 'fill' | 'duotone';
/** Same props the views passed to the earlier packs: size, weight, plus any SVG attribute. */
export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string; weight?: Weight };
export interface FluentDrawing { color: boolean; solid: string; line?: string }

/** One icon from a generated Fluent drawing (iconsFluent.generated.ts): full colour or solid; the
 *  outline drawing, where generated, for weight="regular" (the phone dock's idle tabs). */
export const make = (icon: FluentDrawing) => function FluentIcon({ size = 24, weight, ...rest }: IconProps) {
    const uid = useId().replaceAll(/[^\w-]/g, '');
    const outline = !!icon.line && (weight === 'regular' || weight === 'light' || weight === 'thin');
    // Colour drawings name their gradients: one set per copy, or a hidden first copy blanks the others.
    const html = outline ? icon.line! : icon.color ? icon.solid.replaceAll(/ic_fluent_\w+?__[a-z]+/g, (id) => `${id}-${uid}`) : icon.solid;
    const label = rest['aria-label'];
    return (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" role={label ? 'img' : undefined} aria-hidden={label ? undefined : true} {...rest}
            // Static drawings generated from @fluentui/svg-icons at build time, never user data.
            dangerouslySetInnerHTML={{ __html: html }} />
    );
};
