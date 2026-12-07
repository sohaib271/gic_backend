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
