// attendence.service.ts
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Class, ClassDocument } from 'src/class/schema/class.schema';
import { Attendance, AttendenceDocument } from './schema/attendence.schema';
import { User, UserDocument } from 'src/user/schema/user.schema';
import { NotificationService } from 'src/notification/notification.service';
import {
  BulkAttendenceDto,
  CreateAttendenceDto,
  UpdateAttendenceDto,
} from './dto/attendence.dto';

@Injectable()
export class AttendenceService {
  private logger = new Logger('AttendenceService');

  /**
   * Fields an attendance record may expose.
   *
   * An allowlist, because `timestamps: true` on the schema plus Mongoose's
   * `__v` mean every read leaked `createdAt`, `updatedAt` and `__v`. Those
   * describe the audit trail rather than the lecture, and the mobile client
   * has no use for them. Listing the fields explicitly also means a column
   * added to the schema later stays server-side until someone decides it
   * belongs in a response.
   */
  private static readonly ATTENDANCE_RESPONSE_FIELDS =
    '_id classId studentId teacherId attendenceStatus date lectureNumber subjectId';

  /**
   * Strips audit/bookkeeping keys from a freshly written document before it is
   * handed back. The single-record mark and update endpoints return the
   * Mongoose document itself, so without this they would still carry
   * `createdAt`, `updatedAt` and `__v`.
   */
  private toPublicRecord(record: any) {
    const plain =
      record && typeof record.toObject === "function" ? record.toObject() : { ...record };
    const out: Record<string, any> = {};
    for (const field of AttendenceService.ATTENDANCE_RESPONSE_FIELDS.split(" ")) {
      if (field in plain) out[field] = plain[field];
    }
    return out;
  }

  constructor(
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(Attendance.name)
    private attendenceModel: Model<AttendenceDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private notificationService: NotificationService,
  ) {}

private isPaginationRequested(page?: number, limit?: number) {
  return Number.isFinite(page) || Number.isFinite(limit);
}

private getPagination(page?: number, limit?: number) {
  const safePage = Number.isFinite(page) && page && page > 0 ? Math.floor(page) : 1;
  const safeLimit = Number.isFinite(limit) && limit && limit > 0 ? Math.min(Math.floor(limit), 100) : 25;
  return {
    page: safePage,
    limit: safeLimit,
    skip: (safePage - 1) * safeLimit,
  };
}

private paginationMeta(total: number, page: number, limit: number) {
  return {
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

  // ✅ Parse date string correctly — treat it as a local calendar date
// "2025-04-28" should mean April 28 regardless of server timezone

parseDateToUTCRange(dateStr: string): { dayStart: Date; dayEnd: Date; dayName: string } {
  // Split and build UTC midnight explicitly to avoid timezone shifts
  const [year, month, day] = dateStr.split("-").map(Number);

  // ✅ Build as UTC so server timezone doesn't shift the date
  const dayStart = new Date(Date.UTC(year, month - 1, day, 0,  0,  0, 0));
  const dayEnd   = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));

  const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const dayName  = dayNames[dayStart.getUTCDay()]; // ✅ use getUTCDay() not getDay()

  return { dayStart, dayEnd, dayName };
}

// ✅ Get current time in PKT (UTC+5) — needed if your school is in Pakistan
getNowInPKT():{ nowTotal: number } {
  const now        = new Date();
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const pktOffset  = 5 * 60; // PKT = UTC+5
  const pktMinutes = (utcMinutes + pktOffset) % (24 * 60);
  return { nowTotal: pktMinutes };
}

  async markAttendence(dto: CreateAttendenceDto) {
  const [cls, teacher] = await Promise.all([
    this.classModel.findById(dto.classId).select("assignes classStudents className").lean(),
    this.userModel.exists({ _id: dto.teacherId, role: "proff" }),
  ]);
  if (!cls) throw new NotFoundException("Class does not exist");
  if (!teacher) throw new NotFoundException("Teacher does not exist");

    // 3. Teacher must be assigned to this class
    const assignment = cls.assignes?.find(
      (a) => a.teacherId.toString() === dto.teacherId,
    );
    if (
      !assignment ||
      !assignment.schedule ||
      assignment.schedule.length === 0
    ) {
      throw new BadRequestException(
        'Teacher has no schedule assigned in this class',
      );
    }

  const isEnrolled = cls.classStudents?.some((id) => id.toString() === dto.studentId);
  if (!isEnrolled) throw new BadRequestException("Student is not enrolled in this class");

  // ✅ Timezone-safe date parsing
  const { dayStart, dayEnd, dayName } = this.parseDateToUTCRange(dto.date);

  // ✅ Check duplicate
  const duplicate = await this.attendenceModel.exists({
    classId:   dto.classId,
    studentId: dto.studentId,
    teacherId: dto.teacherId,
    date:      { $gte: dayStart, $lte: dayEnd },
    ...(dto.lectureNumber !== undefined && { lectureNumber: dto.lectureNumber }),
  });
  if (duplicate) {
    throw new ConflictException("Attendance already marked for this student on this date");
  }

  // ✅ Check date is today
  const nowUTC      = new Date();
  const todayUTCStr = nowUTC.toISOString().split("T")[0];
  const pktNow      = new Date(nowUTC.getTime() + 5 * 60 * 60 * 1000);
  const pktTodayStr = pktNow.toISOString().split("T")[0];
  if (dto.date !== todayUTCStr && dto.date !== pktTodayStr) {
    throw new ForbiddenException("You can only mark attendance for today's date");
  }

  // ✅ Check schedule day (match the period being marked when available)
  const daySlots = assignment.schedule.filter(
    (s) => s.day.toLowerCase() === dayName.toLowerCase()
  );
  const scheduledSlot =
    daySlots.find((s) => s.lectureNumber === dto.lectureNumber) ?? daySlots[0];
  if (!scheduledSlot) {
    throw new ForbiddenException(`You are not scheduled to teach on ${dayName}`);
  }

  // ✅ Check time window in PKT
  const { nowTotal } = this.getNowInPKT();
  const [startH, startM] = scheduledSlot.startTime.split(":").map(Number);
  const [endH,   endM]   = scheduledSlot.endTime.split(":").map(Number);
  const startTotal = startH * 60 + startM;
  const endTotal   = endH   * 60 + endM;
  const endTotalBuffered = endTotal + 30; 

  if (nowTotal < startTotal || nowTotal > endTotalBuffered) {
    const bufferEndH = Math.floor(endTotalBuffered / 60) % 24;
  const bufferEndM = endTotalBuffered % 60;
  const bufferEndStr = `${String(bufferEndH).padStart(2, "0")}:${String(bufferEndM).padStart(2, "0")}`;
    throw new ForbiddenException(
      `Attendance can only be marked during: ${scheduledSlot.startTime} – ${bufferEndStr}`
    );
  }

  const record = new this.attendenceModel({
    classId:          dto.classId,
    studentId:        dto.studentId,
    teacherId:        dto.teacherId,
    attendenceStatus: dto.attendenceStatus,
    date:             dayStart, // ✅ UTC midnight
    lectureNumber:    dto.lectureNumber,
    ...(dto.subjectId !== undefined ? { subjectId: dto.subjectId } : {}),
  });

  try {
    await record.save();
  } catch (err: any) {
    if (err?.code === 11000) {
      throw new ConflictException(
        `Attendance for lecture ${dto.lectureNumber} has already been marked`,
      );
    }
    throw err;
  }

  // Notify the student that their attendance was marked
  if (cls?.className) {
    this.notifyStudentAttendance(
      dto.studentId,
      dto.teacherId,
      cls.className,
      dto.classId,
      dto.date,
      dto.attendenceStatus,
    );
  }

  return { message: "Attendance marked successfully", record: this.toPublicRecord(record) };
}

  // attendence.service.ts — add this method
  async getMyAttendanceHistory(teacherId: string, classId?: string, page?: number, limit?: number) {
    const filter: any = { teacherId };
    if (classId) filter.classId = classId;
    const shouldPaginate = this.isPaginationRequested(page, limit);
    const pagination = this.getPagination(page, limit);

  const query = this.attendenceModel
    .find(filter)
    .select(AttendenceService.ATTENDANCE_RESPONSE_FIELDS)
    .lean()
    .populate({ path: "studentId", select: "name lastName specialId" })
    .populate({ path: "classId",   select: "className category session" })
    .sort({ date: -1 });
  if (shouldPaginate) query.skip(pagination.skip).limit(pagination.limit);

  const [records, totalRecords] = await Promise.all([
    query,
    shouldPaginate ? this.attendenceModel.countDocuments(filter) : Promise.resolve(0),
  ]);

    // ✅ Group by classId → date → records
    const grouped: Record<
      string,
      { className: string; dates: Record<string, any[]> }
    > = {};

    records.forEach((r: any) => {
      const cid = r.classId?._id?.toString();
      const cname = r.classId?.className ?? 'Unknown';
      const dateKey = new Date(r.date).toISOString().split('T')[0];

      if (!grouped[cid]) grouped[cid] = { className: cname, dates: {} };
      if (!grouped[cid].dates[dateKey]) grouped[cid].dates[dateKey] = [];
      grouped[cid].dates[dateKey].push(r);
    });

    return {
      history: grouped,
      total: shouldPaginate ? totalRecords : records.length,
      ...(shouldPaginate ? this.paginationMeta(totalRecords, pagination.page, pagination.limit) : {}),
    };
  }

// ── Also add: get attendance for a specific class+date (for professor view)
async getClassAttendanceForTeacher(classId: string, teacherId: string, date: string, page?: number, limit?: number) {
  const cls = await this.classModel.findById(classId).select("_id").lean();
  if (!cls) throw new NotFoundException("Class does not exist");

    const isAssigned = await this.isAssigned(teacherId, classId);
    if (!isAssigned)
      throw new ForbiddenException('You are not assigned to this class');

 const { dayStart, dayEnd } = this.parseDateToUTCRange(date);

  const shouldPaginate = this.isPaginationRequested(page, limit);
  const pagination = this.getPagination(page, limit);
  const filter = { classId, teacherId, date: { $gte: dayStart, $lte: dayEnd } };
  const query = this.attendenceModel
    .find(filter)
    .select(AttendenceService.ATTENDANCE_RESPONSE_FIELDS)
    .lean()
    .populate({ path: "studentId", select: "name lastName specialId" })
    .sort({ createdAt: 1 });
  if (shouldPaginate) query.skip(pagination.skip).limit(pagination.limit);

  const [records, totalRecords] = await Promise.all([
    query,
    shouldPaginate ? this.attendenceModel.countDocuments(filter) : Promise.resolve(0),
  ]);

    return {
      date,
      classId,
      records,
      total: shouldPaginate ? totalRecords : records.length,
      ...(shouldPaginate ? this.paginationMeta(totalRecords, pagination.page, pagination.limit) : {}),
    };
  }

  async markBulkAttendence(dto: BulkAttendenceDto) {
  // 1. Validate class
  const [cls, teacher] = await Promise.all([
    this.classModel.findById(dto.classId).select("assignes classStudents className").lean(),
    this.userModel.exists({ _id: dto.teacherId, role: "proff" }),
  ]);
  if (!cls) throw new NotFoundException("Class does not exist");
  if (!teacher) throw new NotFoundException("Teacher does not exist");

  // 3. Find assignment + schedule
  const assignment = cls.assignes?.find(
    (a) => a.teacherId.toString() === dto.teacherId
  );
  if (!assignment) throw new ForbiddenException("Teacher is not assigned to this class");
  if (!assignment.schedule || assignment.schedule.length === 0) {
    throw new BadRequestException("Teacher has no schedule assigned in this class");
  }

  // 4. ✅ Parse date correctly (timezone-safe)
  const { dayStart, dayEnd, dayName } = this.parseDateToUTCRange(dto.date);

  // 5. ✅ Check date is today (compare in UTC)
  const nowUTC       = new Date();
  const todayUTCStr  = nowUTC.toISOString().split("T")[0]; // "2025-04-28"
  if (dto.date !== todayUTCStr) {
    // ✅ Also check PKT date (if server is UTC but school is PKT)
    const pktOffset    = 5 * 60 * 60 * 1000; // 5 hours in ms
    const pktNow       = new Date(nowUTC.getTime() + pktOffset);
    const pktTodayStr  = pktNow.toISOString().split("T")[0];

    if (dto.date !== pktTodayStr) {
      throw new ForbiddenException("You can only mark attendance for today's date");
    }
  }

  // 6. ✅ Check teacher is scheduled on this day. When the teacher teaches
  // several periods of the same class, match the period being marked instead
  // of always validating against the first slot of the day.
  const daySlots = assignment.schedule.filter(
    (s) => s.day.toLowerCase() === dayName.toLowerCase(),
  );
  const scheduledSlot =
    daySlots.find((s) => s.lectureNumber === dto.lectureNumber) ?? daySlots[0];
  if (!scheduledSlot) {
    throw new ForbiddenException(
      `You are not scheduled to teach on ${dayName}. Cannot mark attendance for this date.`
    );
  }

  // 7. ✅ Check current time is within lecture window (in PKT)
  const { nowTotal } = this.getNowInPKT();

    const [startH, startM] = scheduledSlot.startTime.split(':').map(Number);
    const [endH, endM] = scheduledSlot.endTime.split(':').map(Number);
    const startTotal = startH * 60 + startM;
    const endTotal = endH * 60 + endM;
    const endTotalBuffered = endTotal + 30; 

    if (nowTotal < startTotal || nowTotal > endTotalBuffered) {
      const bufferEndH = Math.floor(endTotalBuffered / 60) % 24;
  const bufferEndM = endTotalBuffered % 60;
  const bufferEndStr = `${String(bufferEndH).padStart(2, "0")}:${String(bufferEndM).padStart(2, "0")}`;
      throw new ForbiddenException(
        `Attendance can only be marked during lecture hours: ${scheduledSlot.startTime} – ${bufferEndStr}`,
      );
    }

  // 8. Validate students are enrolled
  const enrolledIds     = new Set(cls.classStudents?.map((id) => id.toString()));
  const invalidStudents = dto.records.filter((r) => !enrolledIds.has(r.studentId));
  if (invalidStudents.length > 0) {
    throw new BadRequestException(
      `These students are not enrolled: ${invalidStudents.map((r) => r.studentId).join(", ")}`
    );
  }

  // 9. Upsert per student.
  //
  // The app marks a partly-done lecture in mixed mode: students that already
  // have a record are PATCHed one by one, and the rest go through this bulk
  // call. So an existing record must never reject the request — the records
  // for those students are updated, and only the genuinely new ones inserted.
  // The previous "does any record exist for this period" check returned 409 for
  // exactly that sequence, leaving the teacher unable to finish the class.
  const studentIds = dto.records.map((r) => r.studentId);
  const existing = await this.attendenceModel
    .find({
      classId:   dto.classId,
      teacherId: dto.teacherId,
      date:      { $gte: dayStart, $lte: dayEnd },
      lectureNumber: dto.lectureNumber,
      studentId: { $in: studentIds },
    })
    .select('studentId')
    .lean();

  const existingIds = new Set(existing.map((d) => d.studentId.toString()));

  const toInsert = dto.records.filter((r) => !existingIds.has(r.studentId));
  const toUpdate = dto.records.filter((r) => existingIds.has(r.studentId));

  const slotFilter = (studentId: string) => ({
    classId: dto.classId,
    teacherId: dto.teacherId,
    date: { $gte: dayStart, $lte: dayEnd },
    lectureNumber: dto.lectureNumber,
    studentId,
  });

  if (toUpdate.length > 0) {
    await this.attendenceModel.bulkWrite(
      toUpdate.map((r) => ({
        updateOne: {
          filter: slotFilter(r.studentId),
          update: {
            $set: {
              attendenceStatus: r.attendenceStatus,
              ...(dto.subjectId !== undefined ? { subjectId: dto.subjectId } : {}),
            },
          },
        },
      })),
    );
  }

  const records = toInsert.map((r) => ({
    classId:          dto.classId,
    studentId:        r.studentId,
    teacherId:        dto.teacherId,
    attendenceStatus: r.attendenceStatus,
    date:             dayStart, // ✅ store UTC midnight, not raw string
    lectureNumber:    dto.lectureNumber,
    ...(dto.subjectId !== undefined ? { subjectId: dto.subjectId } : {}),
  }));

  if (records.length > 0) {
    try {
      await this.attendenceModel.insertMany(records, { ordered: false });
    } catch (err: any) {
      // ordered:false means one clash does not discard the good rows, so a
      // duplicate is only worth reporting if nothing at all landed.
      if (err?.code === 11000 || err?.writeErrors?.some((e: any) => e?.code === 11000)) {
        const landed = await this.attendenceModel.countDocuments({
          classId:   dto.classId,
          teacherId: dto.teacherId,
          date:      { $gte: dayStart, $lte: dayEnd },
          lectureNumber: dto.lectureNumber,
          studentId: { $in: studentIds },
        });
        if (landed === 0) {
          throw new ConflictException(
            `Attendance for lecture ${dto.lectureNumber} could not be saved`,
          );
        }
      } else {
        throw err;
      }
    }
  }

  // Notifications describe the final state of the period, not just the rows
  // this particular call happened to insert.
  const finalRecords = dto.records.map((r) => ({
    studentId: r.studentId,
    attendenceStatus: r.attendenceStatus,
  }));

  // Notify:
  // 1) Each student with their attendance status (type 'attendance')
  // 2) The teacher with a class summary (data.kind = 'attendance_summary')
  if (cls?.className) {
    for (const r of finalRecords) {
      this.notifyStudentAttendance(
        r.studentId,
        dto.teacherId,
        cls.className,
        dto.classId,
        dto.date,
        r.attendenceStatus,
      );
    }

    const present = finalRecords.filter((r) => r.attendenceStatus === 'P').length;
    const absent = finalRecords.filter((r) => r.attendenceStatus === 'A').length;
    const leave = finalRecords.filter((r) => r.attendenceStatus === 'L').length;

    this.notificationService
      .create({
        userId: dto.teacherId,
        senderId: dto.teacherId,
        senderName: 'Attendance',
        senderRole: 'proff',
        type: 'attendance',
        title: 'Attendance Marked',
        message: `Attendance marked for ${cls.className} on ${dto.date} — Present: ${present}, Absent: ${absent}, Leave: ${leave}.`,
        data: {
          kind: 'attendance_summary',
          classId: dto.classId,
          className: cls.className,
          date: dto.date,
          present,
          absent,
          leave,
        },
        classNames: [],
      })
      .catch((err) =>
        this.logger.error(`Attendance summary notification failed: ${err}`),
      );
  }

  return {
    message: `Attendance marked for ${finalRecords.length} students`,
    date: dto.date,
    classId: dto.classId,
    lectureNumber: dto.lectureNumber,
    inserted: records.length,
    updated: toUpdate.length,
  };
}

  // ── Get attendance for a class on a specific date ─────────
  //
  // `filters` narrows the result to one lecture (period), subject or teacher.
  // Without it the client received every period of the day mixed together, so
  // a co-teacher's earlier lecture pre-filled the next teacher's sheet.
  async getClassAttendenceByDate(
    classId: string,
    date: string,
    page?: number,
    limit?: number,
    filters?: { lectureNumber?: number; subjectId?: number; teacherId?: string },
  ) {
    const cls = await this.classModel.findById(classId).select("_id").lean();
    if (!cls) throw new NotFoundException("Class does not exist");

   const { dayStart, dayEnd } = this.parseDateToUTCRange(date);

    const shouldPaginate = this.isPaginationRequested(page, limit);
    const pagination = this.getPagination(page, limit);
    const filter: Record<string, any> = {
      classId,
      date: { $gte: dayStart, $lte: dayEnd },
    };
    if (Number.isFinite(filters?.lectureNumber)) {
      filter.lectureNumber = filters!.lectureNumber;
    }
    if (Number.isFinite(filters?.subjectId)) {
      filter.subjectId = filters!.subjectId;
    }
    if (filters?.teacherId) {
      filter.teacherId = filters.teacherId;
    }
    const query = this.attendenceModel
      .find(filter)
      .select(AttendenceService.ATTENDANCE_RESPONSE_FIELDS)
      .lean()
      .populate({ path: "studentId", select: "name lastName specialId" })
      .populate({ path: "teacherId", select: "name lastName" })
      .sort({ lectureNumber: 1 });
    if (shouldPaginate) query.skip(pagination.skip).limit(pagination.limit);

    const [records, totalRecords] = await Promise.all([
      query,
      shouldPaginate ? this.attendenceModel.countDocuments(filter) : Promise.resolve(0),
    ]);

    return {
      date,
      classId,
      total: shouldPaginate ? totalRecords : records.length,
      records,
      ...(shouldPaginate ? this.paginationMeta(totalRecords, pagination.page, pagination.limit) : {}),
    };
  }

  // ── Get attendance summary for a student in a class, optionally by date ──
  async getStudentAttendence(
    classId: string,
    studentId: string,
    date?: string,
    page?: number,
    limit?: number,
  ) {
    const shouldPaginate = this.isPaginationRequested(page, limit);
    const pagination = this.getPagination(page, limit);
    const filter: any = { classId, studentId };

    if (date) {
      const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
      const { dayStart, dayEnd } = this.parseDateToUTCRange(date);
      if (
        !isoDatePattern.test(date) ||
        Number.isNaN(dayStart.getTime()) ||
        dayStart.toISOString().split('T')[0] !== date
      ) {
        throw new BadRequestException('Invalid date format. Use YYYY-MM-DD');
      }
      filter.date = { $gte: dayStart, $lte: dayEnd };
    }

    const recordsQuery = this.attendenceModel
      .find(filter)
      .select(AttendenceService.ATTENDANCE_RESPONSE_FIELDS)
      .sort({ date: -1, lectureNumber: 1 })
      .lean();
    if (shouldPaginate) recordsQuery.skip(pagination.skip).limit(pagination.limit);

    const [records, total, present, absent, leave] = await Promise.all([
      recordsQuery,
      this.attendenceModel.countDocuments(filter),
      this.attendenceModel.countDocuments({
        ...filter,
        attendenceStatus: 'P',
      }),
      this.attendenceModel.countDocuments({
        ...filter,
        attendenceStatus: 'A',
      }),
      this.attendenceModel.countDocuments({
        ...filter,
        attendenceStatus: 'L',
      }),
    ]);

    const percentage = total > 0 ? ((present / total) * 100).toFixed(1) : "0.0";

    return {
      classId,
      studentId,
      date: date ?? null,
      total,
      present,
      absent,
      leave,
      percentage,
      records,
      ...(shouldPaginate ? this.paginationMeta(total, pagination.page, pagination.limit) : {}),
    };
  }

 async updateAttendance(attendanceId: string, dto: UpdateAttendenceDto) {
  const [cls, teacher] = await Promise.all([
    this.classModel.findById(dto.classId).select("assignes classStudents").lean(),
    this.userModel.exists({ _id: dto.teacherId, role: "proff" }),
  ]);
  if (!cls) throw new NotFoundException("Class does not exist");
  if (!teacher) throw new NotFoundException("Teacher does not exist");

  const isAssigned = await this.isAssigned(dto.teacherId, dto.classId);
  if (!isAssigned) throw new ForbiddenException("Teacher is not assigned to this class");

  const isEnrolled = cls.classStudents?.some((id) => id.toString() === dto.studentId);
  if (!isEnrolled) throw new BadRequestException("Student is not enrolled in this class");

  const record = await this.attendenceModel.findById(attendanceId);
  if (!record) throw new NotFoundException("Attendance record not found");

  if (record.teacherId.toString() !== dto.teacherId || record.classId.toString() !== dto.classId) {
    throw new ForbiddenException("You are not authorized to update this attendance record");
  }

  // A record belongs to exactly one period. Allowing the client to PATCH it
  // while sending a different lectureNumber let one teacher's submission
  // overwrite a co-teacher's earlier lecture.
  if (record.lectureNumber !== dto.lectureNumber) {
    throw new ForbiddenException(
      `This attendance record belongs to lecture ${record.lectureNumber}, not lecture ${dto.lectureNumber}`,
    );
  }

  const assignment = cls.assignes?.find((a) => a.teacherId.toString() === dto.teacherId);
  if (!assignment || !assignment.schedule || assignment.schedule.length === 0) {
    throw new BadRequestException("Teacher has no schedule assigned in this class");
  }

  // ✅ Get record date as UTC string then parse safely
  const recordDateStr = new Date(record.date).toISOString().split("T")[0];
  const { dayName }   = this.parseDateToUTCRange(recordDateStr);

  // ✅ Check record is today
  const nowUTC      = new Date();
  const todayUTCStr = nowUTC.toISOString().split("T")[0];
  const pktNow      = new Date(nowUTC.getTime() + 5 * 60 * 60 * 1000);
  const pktTodayStr = pktNow.toISOString().split("T")[0];
  if (recordDateStr !== todayUTCStr && recordDateStr !== pktTodayStr) {
    throw new ForbiddenException("You can only update attendance for today's date");
  }

  // ✅ Check schedule matches day (match the period being updated when available)
  const daySlots = assignment.schedule.filter(
    (s) => s.day.toLowerCase() === dayName.toLowerCase()
  );
  const scheduledSlot =
    daySlots.find((s) => s.lectureNumber === dto.lectureNumber) ?? daySlots[0];
  if (!scheduledSlot) {
    throw new ForbiddenException(`You are not scheduled to teach on ${dayName}`);
  }

  // ✅ Check time window in PKT
  const { nowTotal } = this.getNowInPKT();
  const [startH, startM] = scheduledSlot.startTime.split(":").map(Number);
  const [endH,   endM]   = scheduledSlot.endTime.split(":").map(Number);
  const startTotal = startH * 60 + startM;
  const endTotal   = endH   * 60 + endM;
  const endTotalBuffered = endTotal + 30; 

  if (nowTotal < startTotal || nowTotal > endTotalBuffered) {
    const bufferEndH = Math.floor(endTotalBuffered / 60) % 24;
  const bufferEndM = endTotalBuffered % 60;
  const bufferEndStr = `${String(bufferEndH).padStart(2, "0")}:${String(bufferEndM).padStart(2, "0")}`;
    throw new ForbiddenException(
      `Attendance can only be updated during: ${scheduledSlot.startTime} – ${bufferEndStr}`
    );
  }

  record.attendenceStatus = dto.attendenceStatus;
  await record.save();
  return { message: "Attendance updated successfully", record: this.toPublicRecord(record) };
}

  // ── helpers ───────────────────────────────────────────────
  private async isAssigned(teacherId: string, classId: string): Promise<boolean> {
    const assignment = await this.classModel.exists({
      _id: classId,
      'assignes.teacherId': teacherId,
    });
    return !!assignment;
  }

  // Notify a single student that their attendance was marked.
  // Fire-and-forget: notification failure should never break marking.
  private notifyStudentAttendance(
    studentId: string,
    teacherId: string,
    className: string,
    classId: string,
    date: string,
    status: string,
  ): void {
    const statusLabel =
      status === 'P' ? 'Present' : status === 'A' ? 'Absent' : 'Leave';

    this.notificationService
      .create({
        userId: studentId,
        senderId: teacherId,
        senderName: 'Teacher',
        senderRole: 'proff',
        type: 'attendance',
        title: 'Attendance Marked',
        message: `Your attendance has been marked ${statusLabel} for ${className} on ${date}.`,
        data: { classId, className, date, status },
        classNames: [],
      })
      .catch((err) =>
        this.logger.error(`Attendance notification failed: ${err}`),
      );
  }

  /* ======================
     STUDENT PROGRESS
  ======================= */
  async getStudentProgress(studentId: string, requester: any) {
    if (!Types.ObjectId.isValid(studentId)) {
      throw new BadRequestException('Invalid student ID');
    }

    const isAdmin = requester?.role === 'admin';
    if (!isAdmin) {
      const hod = await this.userModel
        .findById(requester?.sub)
        .select('isHod department role')
        .lean();
      if (!hod || hod.isHod !== true) {
        throw new ForbiddenException('Only the HOD or admin can view student progress');
      }

      const targetStudent = await this.userModel
        .findById(studentId)
        .select('department')
        .lean();
      const hodDept = (hod as any).department?.toString();
      const studentDept = (targetStudent as any)?.department?.toString();
      if (!hodDept || !studentDept || hodDept !== studentDept) {
        throw new ForbiddenException('Student is not in your department');
      }
    }

    const student = await this.userModel
      .findById(studentId)
      .populate('department', 'code category name')
      .lean();

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const [attendance] = await this.attendenceModel.aggregate([
      {
        $match: {
          studentId: {
            $in: [studentId, new Types.ObjectId(studentId)],
          },
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          present: {
            $sum: { $cond: [{ $eq: ['$attendenceStatus', 'P'] }, 1, 0] },
          },
          absent: {
            $sum: { $cond: [{ $eq: ['$attendenceStatus', 'A'] }, 1, 0] },
          },
          leave: {
            $sum: { $cond: [{ $eq: ['$attendenceStatus', 'L'] }, 1, 0] },
          },
        },
      },
    ]);

    const total = attendance?.total ?? 0;
    const present = attendance?.present ?? 0;
    const absent = attendance?.absent ?? 0;
    const leave = attendance?.leave ?? 0;
    const percentage = total > 0 ? Math.round(((present + leave) / total) * 100) : 0;

    const profile: Record<string, unknown> = {
      _id: student._id,
      name: student.name,
      lastName: student.lastName,
      email: student.email,
      phone: student.phone,
      gender: student.gender,
      shift: student.shift,
      session: student.session,
      category: student.category,
      class: student.class,
      specialId: student.specialId,
      department: student.department,
      matricMarks: student.matricMarks,
      interMarks: student.interMarks,
      subjects: student.subjects,
      isActive: student.isActive,
      struckOff: student.struckOff,
      createdAt: (student as any).createdAt,
    };

    return {
      profile,
      attendance: { total, present, absent, leave, percentage, average: percentage },
    };
  }
}
