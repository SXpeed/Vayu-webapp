// Icon pack: Microsoft Fluent UI System Icons (MIT): full colour where Fluent draws one, solid
// otherwise, under the names the views import. Drawings: iconsFluent.generated.ts (npm run icons).
import { MessageCircle, CreditCard } from './iconsFluent.generated';
import { brandMarks } from './brandMarks';

export * from './iconsFluent.generated';
export type { IconProps } from './fluentIcon';
export { BRAND_LOGOS } from './brandMarks';
export const { WhatsAppLogo, RazorpayLogo } = brandMarks(MessageCircle, CreditCard);
