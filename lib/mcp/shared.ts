import {z} from 'zod/v4';
import {layoutIds} from '../layout-registry';
import {TEXT_SIZE_IDS,type TextSizePreset} from '../template-looks';

/**
 * What a client is told about each tool before it calls it. Claude reads these to decide when to ask
 * the person first, so every tool states them all rather than leaving them to the spec's defaults
 * (which treat an unmarked write as destructive and every tool as open-world):
 * - title: a short human name, sentence case, the same in every workspace.
 * - readOnlyHint: also decides whether `workspace` is required (lib/mcp.ts registerFor).
 * - destructiveHint, on every write: true when it deletes, retires or withdraws something, publishes
 *   or changes what the live library offers, discards stored work with no revision to go back to, or
 *   touches the live output.
 * - openWorldHint: true when it reaches beyond this deployment (the centralreform.live setlist, the
 *   partner congregation's shared library, an image fetched from a URL, a link anyone can open).
 * - idempotentHint, where repeating the same call changes nothing further.
 */
type HintsAll={title:string;openWorldHint:boolean;idempotentHint?:boolean};
export type ToolAnnotations=HintsAll&({readOnlyHint:true;destructiveHint?:never}|{readOnlyHint:false;destructiveHint:boolean});
// Each lib/mcp/<area>.ts module registers its tools through this one function, so validation,
// coverage checks and result shaping stay in lib/mcp.ts and cannot drift between areas.
export type RegisterTool=(name:string,description:string,inputSchema:z.ZodObject,annotations:ToolAnnotations)=>void;
// Who this connection serves. Each deployment has its own database, issuer and relay, so a token
// reaches one congregation only - but an editor at both holds two connectors that otherwise look
// alike, so every description, result and refusal names the congregation.
export type McpIdentity={workspaceId:string;shortName:string;organizationName:string;host:string};
export type RegisterArea=(register:RegisterTool,identity:McpIdentity)=>void;

// Built when each server is created, so a layout registered after startup is offered too. The
// list keeps the historical order (left, bottom, right, corner) so the published schema is unchanged.
export const layoutId=()=>{const ids=layoutIds(),historical=['left','bottom','right','corner'].filter(id=>ids.includes(id)),added=ids.filter(id=>!historical.includes(id));return z.enum([...historical,...added] as [string,...string[]])};
export const id=z.string().min(1).max(200);
export const version=z.number().int().nonnegative();
export const presentation=z.object({hebrewFontSize:z.number().int().min(24).max(52).optional(),transliterationFontSize:z.number().int().min(20).max(48).optional(),translationFontSize:z.number().int().min(20).max(48).optional(),titleFontSize:z.number().int().min(20).max(42).optional(),hebrewLineHeight:z.number().min(0.9).max(2).optional(),transliterationLineHeight:z.number().min(0.9).max(2).optional(),translationLineHeight:z.number().min(0.9).max(2).optional(),titleLineHeight:z.number().min(0.9).max(2).optional(),hebrewLetterSpacing:z.number().min(-2).max(8).optional(),transliterationLetterSpacing:z.number().min(-2).max(8).optional(),translationLetterSpacing:z.number().min(-2).max(8).optional(),titleLetterSpacing:z.number().min(-2).max(8).optional(),hebrewFontFamily:z.enum(['noto-sans','david-libre','frank-ruhl-libre']).optional(),hebrewFontMatch:z.boolean().optional().describe('Size a serif Hebrew font (David Libre, Frank Ruhl Libre) to match Noto Sans Hebrew, so changing the font keeps the layout. New graphics have it on; set it true when changing the font of an older graphic.'),bottomLayout:z.enum(['columns','stacked']).optional(),bottomSplit:z.number().int().min(20).max(80).optional().describe('Lower third, side by side: where the divider between the transliteration and Hebrew columns sits, as the percentage of their shared width given to the transliteration (20-80). Absent keeps the original columns (about 46%).'),verticalAlignment:z.enum(['top','center','bottom']).optional(),legacyTitleWatermark:z.boolean().optional(),keepHyphenatedWords:z.boolean().optional(),largePrint:z.boolean().optional(),alignment:z.enum(['start','center']).optional(),centerTitle:z.boolean().optional().describe('With alignment center, also center the title (and, on side panels, the Hebrew accent title under it). Ignored otherwise.'),lineSpacing:z.enum(['compact','spacious']).optional(),latinLineBreaks:z.enum(['preserve','paragraphs','phrases']).optional(),imageAssetId:z.string().regex(/^asset_[a-f0-9]{64}$/).optional()}).strict();
export const rowOrder=z.array(z.enum(['he','tr','en'])).length(3).refine(order=>new Set(order).size===3,{message:'rowOrder must list he, tr and en exactly once each'}).describe('Order the Hebrew (he), transliteration (tr) and translation (en) layers stack in on a left or right panel, in both arrangements. Default he, tr, en, which is stored as absent; also sets the order of stacked bottom panels and corner cards. A side-by-side lower third keeps transliteration and Hebrew as two columns, with the translation above them when en comes first and below them otherwise.');
const sourceGroup=z.object({sourceId:z.string().min(1).max(160),blockIds:z.array(z.string().min(1).max(220)).min(1).max(48)}).strict();
const bilingualGroup=sourceGroup.extend({arrangement:z.enum(['together','blocks']).optional().describe('This group\'s own arrangement on a side panel that shows each group separately (preserveGroups); absent, the group follows the graphic\'s arrangement. Set it on hebrewGroups.')}).strict();
const bilingual=z.object({mode:z.literal('bilingual'),hebrewGroups:z.array(bilingualGroup).min(1).max(24),transliterationGroups:z.array(bilingualGroup).min(1).max(24),includeTranslation:z.boolean().optional(),layers:z.array(z.enum(['he','tr','en'])).min(1).max(3).optional(),arrangement:z.enum(['together','blocks']).optional(),rowOrder:rowOrder.optional(),preserveGroups:z.boolean().optional()}).strict();
const originalEnglish=z.object({mode:z.literal('original-en'),englishGroups:z.array(sourceGroup).min(1).max(24)}).strict();
const sourceEnglish=z.object({mode:z.literal('source-en'),englishGroups:z.array(sourceGroup).min(1).max(24)}).strict();
const canonicalContent=z.discriminatedUnion('mode',[bilingual,originalEnglish,sourceEnglish]);
const variantOverride=z.object({sourceId:z.string().min(1).max(160),blockId:z.string().min(1).max(220),channel:z.enum(['he','tr','en']),sourceText:z.string().min(1).max(4000),localText:z.string().min(1).max(4000)}).strict();
const localVariant=z.object({mode:z.literal('local-variant'),label:z.string().min(1).max(80),reason:z.string().min(1).max(500).optional(),base:canonicalContent,overrides:z.array(variantOverride).min(1).max(96)}).strict();
const custom=z.object({mode:z.literal('custom'),text:z.string().min(1).max(4000)}).strict();
// The congregation's own lines laid out like a siddur passage, for Hebrew no source holds.
const customRow=z.object({he:z.string().max(1000).optional(),tr:z.string().max(1000).optional(),en:z.string().max(1000).optional()}).strict();
const customLines=z.object({mode:z.literal('custom'),rows:z.array(customRow).min(1).max(24).describe('Your own lines, each a Hebrew line (he), its transliteration (tr) and optionally a translation (en), drawn exactly as a source passage is: Hebrew right to left, a panel row per line, a lower third\'s two columns. Use instead of text.'),rowOrder:rowOrder.optional()}).strict();
const content=z.union([canonicalContent,localVariant,custom,customLines]);
// R-A6 - optional: left out, the draft takes the layout's look (list_templates `looks`).
export const templateCueId=z.string().min(1).max(80).describe("A baseline template id from list_templates. Leave it out to use the layout's default look; it contributes motion and timing only.");
export const textSize=z.enum(TEXT_SIZE_IDS as [TextSizePreset,...TextSizePreset[]]).describe("A named text size: comfortable uses the template's sizes; large is a floor of 49/41/41/41 for Hebrew/transliteration/translation/title; compact uses 34/28/24/28. Larger explicit font sizes are preserved.");
export const draftFields=()=>z.object({name:z.string().min(1).max(80),title:z.string().min(1).max(100),accentTitle:z.string().max(60).optional(),layout:layoutId(),templateCueId:templateCueId.optional(),content,presentation:presentation.optional()}).strict();
// T1 - opt out of the workspace's house defaults (get_authoring_defaults) for this one call.
export const applyDefaults=z.boolean().describe("false skips this workspace's house defaults (get_authoring_defaults) for this call. Left out, they apply; a value the call names itself always wins.");
