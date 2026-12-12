/** Native project reservations: whole explicitly selected intervals, never consultation slots. */
import { z } from "zod";
import { ProjectActorSchema, ProjectOpaque, ProjectDigest, projectHash, projectLine, type ProjectSubmission } from "./project-booking-schema.js";
import { bookingTimezone, CalendarTokensSchema, QuickBookingCalendarSchema } from "./quick-booking-schema.js";
export { ProjectActorSchema as ProjectCalendarActorSchema, projectHash as calendarHash };
export type ProjectCalendarActor = z.infer<typeof ProjectActorSchema>;
export const ProjectCalendarApplicationSchema=z.object({clientId:z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u),clientSecret:z.string().min(8).max(4096).regex(/^[\x21-\x7e]+$/u)}).strict();
const stamp=z.string().datetime(),version=z.number().int().nonnegative().safe();
const eventDate = z.string().date();
const eventInstant = z.string().max(40).datetime({ offset: true });
export const ProjectCalendarEventId = z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/u);
export const ProjectCalendarEventEtag = z.string().max(256).regex(/^"[\x21\x23-\x7e]+"$/u);
const eventFields = { title: projectLine(300, 1), location: projectLine(500).default("") };
const eventWrite = z.discriminatedUnion("allDay", [
 z.object({ ...eventFields, allDay: z.literal(true), start: eventDate, end: eventDate }).strict(),
 z.object({ ...eventFields, allDay: z.literal(false), start: eventInstant, end: eventInstant }).strict(),
]).refine(event => {
 const start = Date.parse(event.start), end = Date.parse(event.end);
 return Number.isFinite(start) && Number.isFinite(end) && end > start;
}, { path: ["end"], message: "End must be after start." });
export type ProjectCalendarEventWrite = z.infer<typeof eventWrite>;
export const ProjectCalendarEventCreateSchema = z.object({
 expectedVersion: version, requestId: z.string().uuid().transform(id => id.toLowerCase()), event: eventWrite,
}).strict();
export const ProjectCalendarEventUpdateSchema = z.object({
 expectedVersion: version, eventId: ProjectCalendarEventId, etag: ProjectCalendarEventEtag, event: eventWrite,
}).strict();
export const ProjectCalendarIntervalSchema=z.object({expectedVersion:version,requestId:ProjectOpaque,start:z.string().datetime({offset:true}),end:z.string().datetime({offset:true}),timezone:bookingTimezone,bufferMinutes:z.number().int().min(0).max(1440)}).strict().superRefine((v,c)=>{
 const a=Date.parse(v.start),b=Date.parse(v.end);if(b<=a||b-a>14*86400000)c.addIssue({code:"custom",message:"Choose a positive project interval of at most 14 days."});
 if(!Number.isFinite(a)||!Number.isFinite(b))return;
 try{for(const iso of [v.start,v.end]){const supplied=iso.endsWith("Z")?0:(iso.at(-6)==="-"?-1:1)*(Number(iso.slice(-5,-3))*60+Number(iso.slice(-2))),parts=new Intl.DateTimeFormat("en-US",{timeZone:v.timezone,timeZoneName:"longOffset"}).formatToParts(new Date(iso)),offset=parts.find(p=>p.type==="timeZoneName")?.value||"",m=/^GMT(?:([+-])(\d{2}):(\d{2}))?$/u.exec(offset),actual=m?(m[1]==="-"?-1:1)*(Number(m[2]||0)*60+Number(m[3]||0)):NaN;if(supplied!==actual)c.addIssue({code:"custom",message:"Time offsets must match the selected timezone."});}}catch{c.addIssue({code:"custom",message:"Choose a valid timezone and interval."});}
});
export const ProjectCalendarSourceSchema=z.object({submissionId:ProjectOpaque,formVersion:z.number().int().positive().safe(),formDigest:ProjectDigest,contentHash:ProjectDigest}).strict();
export const ProjectCalendarReservationSchema=z.object({id:ProjectOpaque,requestId:ProjectOpaque,actorId:projectLine(180,1),requestVersion:version,commandHash:ProjectDigest,eventDigest:ProjectDigest,source:ProjectCalendarSourceSchema,
 start:stamp,end:stamp,timezone:bookingTimezone,bufferMinutes:z.number().int().min(0).max(1440),calendarId:projectLine(1024,1),googleSubject:projectLine(300,1),clientId:projectLine(300,1),epoch:ProjectOpaque,
 title:projectLine(300,1),contactName:projectLine(180),contactEmail:z.string().email().max(240).nullable(),providerEventId:z.string().regex(/^pf[a-f0-9]{64}$/u),status:z.enum(["pending","confirmed","attention"]),createdAt:stamp,updatedAt:stamp,verifiedAt:stamp.nullable(),htmlLink:z.string().max(2048).nullable(),lastVerifiedReceipt:z.object({providerEventId:z.string().regex(/^pf[a-f0-9]{64}$/u),verifiedAt:stamp,htmlLink:z.string().max(2048).nullable()}).strict().nullable(),lastError:z.enum(["unknown_provider_outcome","receipt_unverified","original_calendar_required"]).nullable()}).strict();
export type ProjectCalendarReservation=z.infer<typeof ProjectCalendarReservationSchema>;
export const ProjectCalendarDocumentSchema=z.object({schemaVersion:z.literal(1),tenantId:z.literal("client-chicagoshots"),version,epoch:ProjectOpaque,application:ProjectCalendarApplicationSchema.nullable(),settings:z.object({calendarId:projectLine(1024)}).strict(),
 pending:z.object({attemptId:ProjectOpaque,actor:ProjectActorSchema,clientId:projectLine(300,1),configurationDigest:ProjectDigest,requestVersion:version,authorizationState:ProjectOpaque,stateDigest:ProjectDigest,nonce:ProjectOpaque,verifier:z.string().regex(/^[A-Za-z0-9_-]{64}$/u),includeTasks:z.literal(true).optional(),phase:z.enum(["pending","exchanging"]),expiresAt:z.number().int().positive().safe()}).strict().nullable(),
 completed:z.object({attemptId:ProjectOpaque,actor:ProjectActorSchema,stateDigest:ProjectDigest,codeDigest:ProjectDigest,clientId:projectLine(300,1)}).strict().nullable(),
 connection:z.object({ownerUserId:projectLine(180,1),clientId:projectLine(300,1),subject:projectLine(300,1),email:z.string().email().max(240),tokens:CalendarTokensSchema,calendars:z.array(QuickBookingCalendarSchema).max(100),connectedAt:stamp}).strict().nullable(),reservations:z.array(ProjectCalendarReservationSchema).max(1000)}).strict();
export type ProjectCalendarDocument=z.infer<typeof ProjectCalendarDocumentSchema>;
export type CanonicalProjectSubmission=Readonly<ProjectSubmission>;
export class ProjectCalendarError extends Error{constructor(public readonly code:string,public readonly statusCode=503){super(({PROJECT_CALENDAR_INPUT:"Check the project calendar fields.",PROJECT_CALENDAR_AUTHORITY:"Current ChicagoShots manager access is required.",PROJECT_CALENDAR_CONFLICT:"The calendar or original request changed. Refresh before continuing.",PROJECT_CALENDAR_EVENT_CONFLICT:"Google Calendar has a different version of this event. Refresh the calendar and reopen the event before editing.",PROJECT_CALENDAR_EVENT_NOT_EDITABLE:"This event can only be edited in Google Calendar.",PROJECT_CALENDAR_EVENT_REQUEST_CONFLICT:"This save request belongs to a different event. Refresh the calendar before trying again.",PROJECT_CALENDAR_EVENT_UNCONFIRMED:"PhantomForce could not confirm the Google Calendar save. Refresh the calendar before trying again.",PROJECT_CALENDAR_BUSY:"This project interval overlaps another reservation or a busy calendar event.",PROJECT_CALENDAR_TASKS_ACCOUNT_MISMATCH:"Sign in with the Google account already connected to this calendar.",PROJECT_CALENDAR_SETUP_REQUIRED:"Configure a Google Calendar application before connecting.",PROJECT_CALENDAR_CONNECTION_REQUIRED:"Connect and select the original owned Google Calendar.",PROJECT_CALENDAR_CAPACITY:"Project calendar capacity has been reached. Existing reservations were preserved."} as Record<string,string>)[code]||"The project calendar could not be verified. Existing reservations were preserved.");this.name="ProjectCalendarError";}}
export function calendarFail(code="PROJECT_CALENDAR_UNAVAILABLE",status=503):never{throw new ProjectCalendarError(code,status);}
export function reservationCommand(row:Pick<ProjectCalendarReservation,"actorId"|"requestVersion"|"source"|"requestId"|"start"|"end"|"timezone"|"bufferMinutes">){return projectHash(["project-calendar-command-v1",row.actorId,row.requestVersion,row.source,row.requestId,row.start,row.end,row.timezone,row.bufferMinutes]);}
export function reservationEventDigest(row:Pick<ProjectCalendarReservation,"id"|"source"|"start"|"end"|"timezone"|"bufferMinutes"|"calendarId"|"googleSubject"|"clientId"|"epoch">){return projectHash(["project-calendar-event-binding-v1",row.id,row.source,row.start,row.end,row.timezone,row.bufferMinutes,row.calendarId,row.googleSubject,row.clientId,row.epoch]);}
export function validateProjectCalendarDocument(doc:ProjectCalendarDocument){
 if(new Set(doc.reservations.map(r=>r.id)).size!==doc.reservations.length||new Set(doc.reservations.map(r=>r.requestId)).size!==doc.reservations.length||new Set(doc.reservations.map(r=>r.providerEventId)).size!==doc.reservations.length)calendarFail();
 if(doc.connection&&new Set(doc.connection.calendars.map(c=>c.id)).size!==doc.connection.calendars.length)calendarFail();
 if(doc.pending&&doc.pending.stateDigest!==projectHash(doc.pending.authorizationState))calendarFail();
 for(const row of doc.reservations)if(Date.parse(row.end)<=Date.parse(row.start)||Date.parse(row.end)-Date.parse(row.start)>14*86400000||Date.parse(row.updatedAt)<Date.parse(row.createdAt)||row.lastVerifiedReceipt&&row.lastVerifiedReceipt.providerEventId!==row.providerEventId||row.commandHash!==reservationCommand(row)||row.eventDigest!==reservationEventDigest(row)||row.providerEventId!=="pf"+projectHash(["project-calendar-event-v1",row.id])||row.status==="confirmed"&&(!row.verifiedAt||row.lastError)||row.status!=="confirmed"&&(row.verifiedAt||row.htmlLink))calendarFail();
}
