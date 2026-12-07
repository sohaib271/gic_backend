import {
  IsDateString,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';
import {
  HomeworkCompletion,
  ParticipationLevel,
  ReportBehaviour,
} from '../schema/student-report.schema';

export class CreateStudentReportDto {
  @IsMongoId({ message: 'Invalid student ID' })
  studentId!: string;

  @IsOptional()
  @IsMongoId({ message: 'Invalid class ID' })
  classId?: string;

  @IsOptional()
  @IsMongoId({ message: 'Invalid teacher ID' })
  teacherId?: string;

  @IsNotEmpty({ message: 'Behaviour is required' })
  @IsString()
  @IsIn(Object.values(ReportBehaviour), {
    message: 'Behaviour must be excellent, good or bad',
  })
  behaviour!: ReportBehaviour;

  @IsOptional()
  @IsIn(Object.values(ParticipationLevel), {
    message:
      'Participation must be very_active, normal, less_active or not_participating',
  })
  participation?: ParticipationLevel;

  @IsOptional()
  @IsIn(Object.values(HomeworkCompletion), {
    message:
      'Homework must be always_complete, sometimes_complete or never_complete',
  })
  homework?: HomeworkCompletion;

  @IsOptional()
  @IsString()
  subject?: string;

  @IsOptional()
  @IsNumber()
  lectureNumber?: number;

  @IsOptional()
  @IsString()
  remark?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Invalid date' })
  date?: string;
}
