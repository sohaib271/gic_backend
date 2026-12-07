import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { User } from 'src/user/schema/user.schema';
import { Class } from 'src/class/schema/class.schema';

export type StudentReportDocument = StudentReport & Document;

export enum ReportBehaviour {
  EXCELLENT = 'excellent',
  GOOD = 'good',
  BAD = 'bad',
}

export enum ParticipationLevel {
  VERY_ACTIVE = 'very_active',
  NORMAL = 'normal',
  LESS_ACTIVE = 'less_active',
  NOT_PARTICIPATING = 'not_participating',
}

export enum HomeworkCompletion {
  ALWAYS_COMPLETE = 'always_complete',
  SOMETIMES_COMPLETE = 'sometimes_complete',
  NEVER_COMPLETE = 'never_complete',
}

@Schema({ timestamps: true })
export class StudentReport {
  @Prop({ type: Types.ObjectId, ref: User.name, required: true })
  studentId!: Types.ObjectId;

  @Prop({ default: '' })
  studentName!: string;

  @Prop({ type: Types.ObjectId, ref: Class.name, required: false })
  classId?: Types.ObjectId;

  @Prop({ default: '' })
  className!: string;

  @Prop({ type: Types.ObjectId, ref: User.name, required: true })
  teacherId!: Types.ObjectId;

  @Prop({ required: true })
  teacherName!: string;

  @Prop({ required: true, enum: Object.values(ReportBehaviour) })
  behaviour!: ReportBehaviour;

  @Prop({ enum: Object.values(ParticipationLevel) })
  participation?: ParticipationLevel;

  @Prop({ enum: Object.values(HomeworkCompletion) })
  homework?: HomeworkCompletion;

  /** Subject of the lecture/period this report is about (e.g. "OOP"). */
  @Prop({ default: '' })
  subject!: string;

  /** Period/lecture number within the class schedule, when known. */
  @Prop({ type: Number })
  lectureNumber?: number;

  /** Teacher photo snapshot so students can see who filed the report. */
  @Prop({ default: '' })
  teacherImage!: string;

  @Prop({ default: '' })
  remark!: string;

  @Prop({ type: Date })
  date?: Date;
}

export const StudentReportSchema = SchemaFactory.createForClass(StudentReport);

StudentReportSchema.index({ studentId: 1 });
StudentReportSchema.index({ classId: 1 });
StudentReportSchema.index({ teacherId: 1 });
StudentReportSchema.index({ createdAt: -1 });
