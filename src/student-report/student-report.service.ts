import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  StudentReport,
  StudentReportDocument,
} from './schema/student-report.schema';
import { User } from 'src/user/schema/user.schema';
import { Class } from 'src/class/schema/class.schema';
import { CreateStudentReportDto } from './dto/create-student-report.dto';
import { NotificationService } from 'src/notification/notification.service';

@Injectable()
export class StudentReportService {
  private readonly logger = new Logger(StudentReportService.name);

  constructor(
    @InjectModel(StudentReport.name)
    private readonly reportModel: Model<StudentReportDocument>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Class.name) private readonly classModel: Model<Class>,
    private readonly notificationService: NotificationService,
  ) {}

  async createReport(
    dto: CreateStudentReportDto,
    authTeacherId: string,
  ): Promise<StudentReportDocument> {
    const teacherId = dto.teacherId ?? authTeacherId;

    const [student, teacher] = await Promise.all([
      this.userModel
        .findById(dto.studentId)
        .select('name lastName department')
        .lean(),
      this.userModel
        .findById(teacherId)
        .select('name lastName role image')
        .lean(),
    ]);

    if (!student) throw new NotFoundException('Student not found');
    if (!teacher) throw new NotFoundException('Teacher not found');

    let className = '';
    let departmentId: Types.ObjectId | undefined;
    if (dto.classId) {
      const cls = await this.classModel
        .findById(dto.classId)
        .select('className departmentId')
        .lean();
      if (cls) {
        className = cls.className;
        departmentId = cls.departmentId as Types.ObjectId | undefined;
      }
    }
    // Fall back to the student's own department when the class is missing.
    if (!departmentId) {
      departmentId = (student as any).department
        ? new Types.ObjectId((student as any).department.toString())
        : undefined;
    }

    const studentName =
      `${(student as any).name ?? ''} ${(student as any).lastName ?? ''}`.trim();
    const teacherName =
      `${(teacher as any).name ?? ''} ${(teacher as any).lastName ?? ''}`.trim();
    const teacherImage = (teacher as any).image?.toString() ?? '';

    const report = new this.reportModel({
      studentId: new Types.ObjectId(dto.studentId),
      studentName,
      classId: dto.classId ? new Types.ObjectId(dto.classId) : undefined,
      className,
      teacherId: new Types.ObjectId(teacherId),
      teacherName,
      behaviour: dto.behaviour,
      participation: dto.participation,
      homework: dto.homework,
      subject: dto.subject?.trim() ?? '',
      lectureNumber: dto.lectureNumber,
      teacherImage,
      remark: dto.remark?.trim() ?? '',
      date: dto.date ? new Date(dto.date) : undefined,
    });

    const saved = await report.save();

    // Notify the student, the submitting teacher and their department HOD —
    // type 'progress' so the app can route these to the Progress screens.
    const recipientIds = new Set<string>([dto.studentId, teacherId]);
    if (departmentId) {
      const hods = await this.userModel
        .find({ isHod: true, department: departmentId })
        .select('_id')
        .lean();
      for (const hod of hods) recipientIds.add(hod._id.toString());
    }

    if (recipientIds.size > 0) {
      this.notificationService
        .createBulk({
          userIds: [...recipientIds],
          senderId: teacherId,
          senderName: teacherName,
          senderRole: (teacher as any).role ?? 'proff',
          type: 'progress',
          title: 'Student Report',
          message: `New ${dto.behaviour} behaviour report for ${studentName}${className ? ` (${className})` : ''}`,
          data: {
            notification_type: 'progress',
            studentId: dto.studentId,
            classId: dto.classId ?? '',
            behaviour: dto.behaviour,
          },
          classNames: className ? [className] : [],
        })
        .catch((err) =>
          this.logger.error(`Student report notification failed: ${err}`),
        );
    }

    return saved;
  }

  async getReportsByStudent(
    studentId: string,
    date?: string,
    subject?: string,
  ) {
    if (!Types.ObjectId.isValid(studentId)) {
      throw new BadRequestException('Invalid student ID');
    }

    const filter: Record<string, any> = {
      studentId: new Types.ObjectId(studentId),
    };

    // Two teachers on the same class file reports for different subjects —
    // callers pass their subject so only their own reports come back.
    const subjectFilter = subject?.trim();
    if (subjectFilter) {
      filter.subject = new RegExp(`^${subjectFilter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    if (date) {
      const dayStart = new Date(date);
      if (Number.isNaN(dayStart.getTime())) {
        throw new BadRequestException('Invalid date');
      }
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);

      // Reports carry an optional teacher-picked `date`; fall back to
      // `createdAt` for older reports that don't have one.
      filter.$or = [
        { date: { $gte: dayStart, $lt: dayEnd } },
        {
          date: { $exists: false },
          createdAt: { $gte: dayStart, $lt: dayEnd },
        },
      ];
    }

    return this.reportModel.find(filter).sort({ createdAt: -1 }).lean();
  }

  async getReportsByClass(classId: string) {
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID');
    }
    return this.reportModel
      .find({ classId: new Types.ObjectId(classId) })
      .sort({ createdAt: -1 })
      .lean();
  }

  async getReportsByTeacher(teacherId: string) {
    if (!Types.ObjectId.isValid(teacherId)) {
      throw new BadRequestException('Invalid teacher ID');
    }
    return this.reportModel
      .find({ teacherId: new Types.ObjectId(teacherId) })
      .sort({ createdAt: -1 })
      .lean();
  }
}
