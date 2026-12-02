import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { parse } from 'csv-parse/sync';
import bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { User, UserDocument } from './schema/user.schema';
import { CreateStudentDto } from './dto/create-user.dto/create-student.dto';
import { CreateProfessorDto } from './dto/create-user.dto/create-professor.dto';
import { CreateStaffDto } from './dto/create-user.dto/create-staff.dto';
import { v4 as uuidv4 } from 'uuid';
import { Department } from 'src/department/schema/department.schema';
import { Class, ClassDocument } from 'src/class/schema/class.schema';
import { Types } from 'mongoose';
import { ImageService } from './image.service';

@Injectable()
export class UserService {
  private readonly spreadsheetRowLimit = 500;
  private readonly blockedImportKeys = new Set(['__proto__', 'constructor', 'prototype']);

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Department.name) private departmentModel: Model<Department>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    private readonly imageService: ImageService,
  ) {}

  hashPassword(password: string) {
    return bcrypt.hash(password, 10);
  }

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

  private paginatedResponse<T>(items: T[], total: number, page: number, limit: number, key: string) {
    return {
      [key]: items,
      total,
      count: items.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /* ======================
     CREATE STUDENT
  ======================= */
async bulkUploadStudents(file: Express.Multer.File) {
  if (!file) {
    throw new BadRequestException('Upload file is required');
  }

  const rows = this.parseStudentImportRows(file);

  const success: {
  row: number;
  student: any;
}[] = [];

const failed: {
  row: number;
  error: string;
}[] = [];

  for (let i = 0; i < rows.length; i++) {
    try {
      const dto = rows[i] as CreateStudentDto;

      const result = await this.createStudent(dto);

      success.push({
        row: i + 2,
        student: result.user,
      });
    } catch (error) {
      failed.push({
        row: i + 2,
        error: error.message,
      });
    }
  }

  return {
    totalRows: rows.length,
    successful: success.length,
    failed: failed.length,
    errors: failed,
  };
}

  private parseStudentImportRows(file: Express.Multer.File) {
    const isCsv =
      file.mimetype === 'text/csv' || file.originalname?.toLowerCase().endsWith('.csv');

    if (!isCsv) {
      throw new BadRequestException('Only CSV files are supported for bulk upload');
    }

    const rows = this.parseCsvRows(file.buffer);

    if (rows.length > this.spreadsheetRowLimit) {
      throw new BadRequestException(
        `Bulk uploads are limited to ${this.spreadsheetRowLimit} rows`,
      );
    }

    return rows.map((row) => this.cleanImportRow(row));
  }

  private parseCsvRows(buffer: Buffer) {
    return parse(buffer, {
      bom: true,
      columns: true,
      skip_empty_lines: true,
      trim: true,
    }) as Record<string, unknown>[];
  }

  private cleanImportRow(row: Record<string, unknown>) {
    const clean: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(row)) {
      if (this.blockedImportKeys.has(key)) continue;
      clean[key] = typeof value === 'string' ? value.trim() : value;
    }

    return clean as unknown as CreateStudentDto;
  }
  async createStudent(dto: CreateStudentDto) {
    try {
      await this.checkDuplicates(dto.cnic);

      const verifyToken = uuidv4();

      const student = new this.userModel({
        ...dto,
        role: 'student',
        password: await this.hashPassword(dto.password),
        verifyToken,
        isQrScanned: false,
        // Created directly by an admin/HOD, so it is usable immediately.
        is_approved: true,
      });
      const department=await this.departmentModel.findById(student.department).select("code").lean();
      if(!department){
        throw new BadRequestException("Department not found");
      }
      student.specialId = `STU-${department.code}-${student.cnic.slice(-4)}`;
      await student.save();
      return {
        message: 'Student created successfully',
        user: this.sanitizeUser(student),
        qrToken: verifyToken,
      };
    } catch (error) {
      // Mongoose validation error (required fields, enum, etc.)
      if (error.name === 'ValidationError') {
        const messages = Object.values(error.errors).map((e: any) => e.message);
        throw new BadRequestException({
          message: 'Validation failed',
          errors: messages,
        });
      }

      // MongoDB duplicate key (unique constraint)
      if (error.code === 11000) {
        const field = Object.keys(error.keyValue)[0];
        const value = error.keyValue[field];
        throw new ConflictException(`${field} '${value}' already exists`);
      }

      // Re-throw known NestJS HTTP exceptions (from checkDuplicates, etc.)
      if (error instanceof HttpException) throw error;

      // Unexpected error
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  /* ======================
     CREATE PROFESSOR
  ======================= */
  async createProfessor(dto: CreateProfessorDto) {
    try {
      await this.checkDuplicates(dto.cnic);

      const verifyToken = uuidv4();
      const usersCount = await this.userModel.countDocuments({ role: "proff" });

      const professor = new this.userModel({
        ...dto,
        role: 'proff',
        password: await this.hashPassword(dto.password),
        verifyToken,
        isQrScanned: false,
        is_approved: true,
        specialId: `PROF-${dto.cnic.slice(-4)}-${usersCount + 1}`,
      });

      await professor.save();

      return {
        message: 'Professor created successfully',
        user: this.sanitizeUser(professor),
        qrToken: verifyToken,
      };
    } catch (error) {
      // Mongoose validation error (required fields, enum, etc.)
      if (error.name === 'ValidationError') {
        const messages = Object.values(error.errors).map((e: any) => e.message);
        throw new BadRequestException({
          message: 'Validation failed',
          errors: messages,
        });
      }

      // MongoDB duplicate key (unique constraint)
      if (error.code === 11000) {
        const field = Object.keys(error.keyValue)[0];
        const value = error.keyValue[field];
        throw new ConflictException(`${field} '${value}' already exists`);
      }

      // Re-throw known NestJS HTTP exceptions (from checkDuplicates, etc.)
      if (error instanceof HttpException) throw error;

      // Unexpected error
      throw new InternalServerErrorException('Something went wrong');
    }
  }
  /* ======================
     CREATE STAFF
  ======================= */
  async createStaff(dto: CreateStaffDto) {
    await this.checkDuplicates(dto.cnic);

    const verifyToken = uuidv4();

    const staff = new this.userModel({
      ...dto,
      role: 'staff',
      password: await this.hashPassword(dto.password),
      verifyToken,
      isQrScanned: false,
      is_approved: true,
    });

    await staff.save();

    return {
      message: 'Staff created successfully',
      user: this.sanitizeUser(staff),
      qrToken: verifyToken,
    };
  }

  /* ======================
     GET ALL USERS
  ======================= */
  async getAllUsers(role?: string,department?:string,page?:number,limit?:number) {
    let filter = {};
    if(role) filter={role};
    if(department) filter={department};
    if(role && department) filter={role,department};
    const shouldPaginate = this.isPaginationRequested(page, limit);
    const pagination = this.getPagination(page, limit);
    const query = this.userModel.find(filter)
      .sort({ createdAt: -1 })
      .lean()
      .populate({
        path: 'department',
        select: '_id name code category' // name is needed for the UI fallback when code is missing
      });

    if (shouldPaginate) {
      query.skip(pagination.skip).limit(pagination.limit);
    }

    const [u, total] = await Promise.all([
      query,
      shouldPaginate ? this.userModel.countDocuments(filter) : Promise.resolve(0),
    ]);

  const users=u.map(user => this.removeNull(user));


    const sanitizedUsers = users.map((user) => this.sanitizeUser(user));
    if (!shouldPaginate) return sanitizedUsers;

    return this.paginatedResponse(sanitizedUsers, total, pagination.page, pagination.limit, 'users');
  }

  async getActiveToday() {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const users = await this.userModel
      .find({ lastLoginAt: { $gte: startOfToday } })
      .sort({ lastLoginAt: -1 })
      .lean()
      .select({
        name: 1,
        lastName: 1,
        email: 1,
        specialId: 1,
        role: 1,
        gender: 1,
        shift: 1,
        lastLoginAt: 1,
        image: 1,
      });

    return users.map((user) => this.removeNull(user));
  }

  private removeNull(obj){
    for (const key in obj) {
    if (obj[key] === null) {
      delete obj[key];
    } else if (typeof obj[key] === 'object' && obj[key] !== null) {
      this.removeNull(obj[key]); // Recursively clean sub-objects like 'department'
    }
  }
  return obj;
};

  async uploadProfileImage(
    userId: string,
    file: Express.Multer.File,
    baseUrl: string,
  ) {
    const user = await this.userModel.findById(userId).lean();
    if (!user) throw new NotFoundException('User not found');

    const saved = await this.imageService.save(file.buffer, userId);
    const url = `${baseUrl}/users/image/${saved.id}`;

    await this.userModel.findByIdAndUpdate(userId, { $set: { image: url } });

    const previousId = this.imageService.extractId(user.image);
    if (previousId) {
      await this.imageService.remove(previousId);
    }

    return {
      message: 'Image uploaded successfully',
      image: url,
      sizeBytes: saved.size,
    };
  }

  /* ======================
     GET USER BY ID
  ======================= */
  async getUserById(id: string) {
    const user = await this.userModel.findById(id).lean().populate('department');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.sanitizeUser(user);
  }

  /* ======================
     GET USER BY SPECIAL ID
  ======================= */
  async getUserBySpecialId(specialId: string) {
    const user = await this.userModel
      .findOne({ specialId })
      .lean()
      .populate('department');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.sanitizeUser(user);
  }

  // class.service.ts
async getTeacherSchedule(teacherId: string, page?: number, limit?: number) {
  const isExist = await this.userModel.exists({ _id: teacherId, role: "proff" });
  if (!isExist) throw new NotFoundException("Teacher not found");
  const shouldPaginate = this.isPaginationRequested(page, limit);
  const pagination = this.getPagination(page, limit);

  // ✅ Find all classes where this teacher is assigned
  const classes = await this.classModel
    .find({ "assignes.teacherId": teacherId })
    .lean()
    .populate({ path: "departmentId", select: "name code" })
    .select("className category class session assignes departmentId");

    if (!classes.length) {
      return { schedule: [] };
    }

    // ✅ Extract only this teacher's schedule entries from each class
    const schedule = classes.flatMap((cls) => {
      const assignment = cls.assignes?.find(
        (a) => a.teacherId.toString() === teacherId,
      );
      if (!assignment) return [];

      return (assignment.schedule ?? []).map((s) => ({
        day: s.day,
        startTime: s.startTime,
        endTime: s.endTime,
        subject: assignment.subject,
        className: cls.className,
        category: cls.category,
        class: cls.class,
        session: cls.session,
        department: (cls.departmentId as any)?.code ?? '—',
      }));
    });
    if (!shouldPaginate) return { schedule };

    return this.paginatedResponse(
      schedule.slice(pagination.skip, pagination.skip + pagination.limit),
      schedule.length,
      pagination.page,
      pagination.limit,
      'schedule',
    );
  }

  async getStudentTimetable(studentId: string) {
    const student = await this.userModel.findById(studentId);
    if (!student || student.role !== 'student') {
      throw new NotFoundException('Student not found');
    }

    const classes = await this.classModel
      .find({ classStudents: studentId })
      .populate({ path: 'departmentId', select: 'name code' })
      .populate({ path: 'assignes.teacherId', select: 'name lastName' })
      .select('className category class session assignes departmentId');

    if (!classes.length) {
      return { studentId, timetable: [] };
    }

    const dayOrder: Record<string, number> = {
      Sunday: 0,
      Monday: 1,
      Tuesday: 2,
      Wednesday: 3,
      Thursday: 4,
      Friday: 5,
      Saturday: 6,
    };

    const flatSchedule = classes.flatMap((cls) => {
      return (cls.assignes ?? []).flatMap((assignment) => {
        return (assignment.schedule ?? []).map((scheduleItem) => ({
          classId: cls._id,
          className: cls.className,
          category: cls.category,
          class: cls.class,
          session: cls.session,
          department:
            (cls.departmentId as any)?.code ||
            (cls.departmentId as any)?.name ||
            'Unknown',
          teacherId: (assignment.teacherId as any)?._id ?? null,
          teacherName: (assignment.teacherId as any)?.name ?? 'Unknown',
          subject: assignment.subject,
          day: scheduleItem.day,
          startTime: scheduleItem.startTime,
          endTime: scheduleItem.endTime,
          sortKey: dayOrder[scheduleItem.day] ?? 99,
        }));
      });
    });

    const timetable = flatSchedule
      .sort((a, b) =>
        a.sortKey !== b.sortKey
          ? a.sortKey - b.sortKey
          : a.startTime.localeCompare(b.startTime),
      )
      .map(({ sortKey, ...rest }) => rest);

    const groupedTimetable = timetable.reduce(
      (acc: Record<string, any[]>, item) => {
        acc[item.day] = acc[item.day] ?? [];
        acc[item.day].push(item);
        return acc;
      },
      {},
    );

    return { studentId, timetable: groupedTimetable };
  }

  /**
   * Student ki aaj ki lectures — teacher ke getTodayLectures jaisa hi,
   * lekin JWT se student identify hota hai, studentId URL mein pass nahi karni.
   */
  async getStudentTodayLectures(studentId: string) {
    const student = await this.userModel
      .findOne({ _id: studentId, role: 'student' })
      .select('_id name lastName')
      .lean();

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    // Pakistan Standard Time (UTC+5) — teacher service jaisa hi logic
    const now = new Date();
    const pktOffset = 5 * 60;
    const pktNow = new Date(now.getTime() + (pktOffset + now.getTimezoneOffset()) * 60000);
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayName = dayNames[pktNow.getDay()];
    const todayStr = pktNow.toISOString().split('T')[0];
    const nowTotal = pktNow.getHours() * 60 + pktNow.getMinutes();

    const classes = await this.classModel
      .find({ classStudents: studentId })
      .populate({ path: 'assignes.teacherId', select: 'name lastName' })
      .select('className class session category assignes');

    if (classes.length === 0) {
      return {
        date: todayStr,
        day: dayName,
        currentTime: `${String(Math.floor(nowTotal / 60)).padStart(2, '0')}:${String(nowTotal % 60).padStart(2, '0')}`,
        totalLectures: 0,
        liveLecture: null,
        lectures: [],
      };
    }

    const lectures: any[] = [];

    for (const cls of classes) {
      for (const assignment of (cls as any).assignes ?? []) {
        for (const slot of assignment.schedule ?? []) {
          if ((slot.day ?? '').toLowerCase() !== dayName.toLowerCase()) continue;

          const startTotal = this.timeToMinutes(slot.startTime);
          const endTotal = this.timeToMinutes(slot.endTime);
          if (startTotal === null || endTotal === null) continue;

          let status: 'upcoming' | 'live' | 'finished';
          if (nowTotal < startTotal) status = 'upcoming';
          else if (nowTotal <= endTotal) status = 'live';
          else status = 'finished';

          const teacher = (assignment.teacherId as any)?._id ? assignment.teacherId : null;

          lectures.push({
            classId: String((cls as any)._id),
            className: (cls as any).className,
            classLevel: (cls as any).class ?? null,
            session: (cls as any).session ?? null,
            category: (cls as any).category ?? null,
            subject: assignment.subject ?? null,
            subjectId: assignment.subjectId ?? null,
            teacherId: teacher?._id ?? null,
            teacherName: teacher
              ? `${teacher.name} ${teacher.lastName ?? ''}`.trim()
              : 'Unknown',
            startTime: slot.startTime,
            endTime: slot.endTime,
            status,
          });
        }
      }
    }

    lectures.sort((a, b) => a.startTime.localeCompare(b.startTime));

    const liveCandidates = lectures.filter((l) => l.status === 'live');
    const liveLecture = liveCandidates.length > 0 ? liveCandidates[0] : null;

    return {
      date: todayStr,
      day: dayName,
      currentTime: `${String(Math.floor(nowTotal / 60)).padStart(2, '0')}:${String(nowTotal % 60).padStart(2, '0')}`,
      totalLectures: lectures.length,
      liveLecture,
      lectures,
    };
  }

  private timeToMinutes(hhmm: string): number | null {
    const match = /^(\d{1,2}):(\d{2})/.exec(hhmm);
    if (!match) return null;
    const h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  }

  /* ======================
     UPDATE USER
  ======================= */
  // user.service.ts — updateUser, add this check
async updateUser(id: string, updateData: any) {
  const user = await this.userModel.findById(id);
  if (!user) throw new NotFoundException('User not found');

  if (updateData.specialId && updateData.specialId !== user.specialId) {
    const existingUser = await this.userModel.exists({ specialId: updateData.specialId });
    if (existingUser) throw new ConflictException('Special ID already exists');
  }

  if (updateData.cnic && updateData.cnic !== user.cnic) {
    const existingUser = await this.userModel.exists({ cnic: updateData.cnic });
    if (existingUser) throw new ConflictException('CNIC already exists');
  }

  // ✅ Don't allow updating these through this endpoint
  delete updateData.password;
  delete updateData.verifyToken;
  delete updateData.isQrScanned;
  delete updateData.role;
  delete updateData.email;     // ✅ email is locked, frontend won't send it but enforce here too
  delete updateData.specialId; // ✅ system-generated, never editable

  Object.assign(user, updateData);
  await user.save();

  return { message: 'User updated successfully', user: this.sanitizeUser(user) };
}

  /* ======================
     DELETE USER
  ======================= */
  async deleteUser(id: string) {
    const user = await this.userModel.findByIdAndDelete(id);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const imageId = this.imageService.extractId(user.image);
    if (imageId) {
      await this.imageService.remove(imageId);
    }

    return {
      message: 'User deleted successfully',
      deletedUser: this.sanitizeUser(user),
    };
  }

  async getLoggedInUser(id: string) {
    const me = await this.userModel.findById(id).lean();

    if (!me) {
      throw new NotFoundException('User not found');
    }
    return {
      user: this.sanitizeUser(me),
    };
  }

  /* ======================
     HELPER: CHECK DUPLICATES
  ======================= */
  private async checkDuplicates(cnic: string) {
    const existingCnic = await this.userModel.exists({ cnic });
    if (existingCnic) {
      throw new ConflictException('CNIC already exists');
    }
  }

  /* ======================
     HELPER: SANITIZE USER
   ======================= */

  /**
   * Everything a client is allowed to see on a user.
   *
   * An allowlist, not a denylist. The previous version deleted `password` and
   * `verifyToken` and passed everything else through, which meant live `otp` /
   * `otpExpiry` / `passwordResetToken` values — enough to take over any
   * account mid-login — were returned by the user list and profile endpoints.
   * A new field added to the schema is now private until it is listed here.
   */
  private static readonly USER_PUBLIC_FIELDS = new Set<string>([
    '_id',
    'id',
    'specialId',
    'email',
    'city',
    'isActive',
    'is_approved',
    'gender',
    'image',
    'name',
    'shift',
    'struckOff',
    'is_apply_leave',
    'is_leave_approved',
    'lastName',
    'cnic',
    'phone',
    'address',
    'role',
    'isQrScanned',
    'lastLoginAt',
    'department',
    'departmentId',
    'session',
    'rollNo',
    'category',
    'subjects',
    'matricMarks',
    'interMarks',
    'class',
    'whatsappNumber',
    'isHod',
    'doj',
    'isPrincipal',
    'is_CTI',
    'qualification',
    'experience',
    'designation',
    'createdAt',
    'updatedAt',
  ]);

  private sanitizeUser(user: any) {
    const userObject = typeof user?.toObject === "function" ? user.toObject() : { ...user };
    for (const key of Object.keys(userObject)) {
      if (!UserService.USER_PUBLIC_FIELDS.has(key)) {
        delete userObject[key];
      }
    }
    if (userObject.role === 'student') {
      delete userObject.is_CTI;
    } else {
      delete userObject.is_apply_leave;
      delete userObject.is_leave_approved;
      if (userObject.isHod === true) {
        delete userObject.struckOff;
        delete userObject.is_CTI;
      } else if (userObject.is_CTI === undefined) {
        userObject.is_CTI = false;
      }
    }
    // struckOff is student-only concept
    if (userObject.role !== 'student') delete userObject.struckOff;
    return userObject;
  }
}
