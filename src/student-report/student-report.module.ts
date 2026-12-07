import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StudentReportController } from './student-report.controller';
import { StudentReportService } from './student-report.service';
import {
  StudentReport,
  StudentReportSchema,
} from './schema/student-report.schema';
import { User, UserSchema } from 'src/user/schema/user.schema';
import { Class, ClassSchema } from 'src/class/schema/class.schema';
import { AuthModule } from 'src/auth/auth.module';
import { NotificationModule } from 'src/notification/notification.module';

@Module({
  imports: [
    AuthModule,
    NotificationModule,
    MongooseModule.forFeature([
      { name: StudentReport.name, schema: StudentReportSchema },
      { name: User.name, schema: UserSchema },
      { name: Class.name, schema: ClassSchema },
    ]),
  ],
  controllers: [StudentReportController],
  providers: [StudentReportService],
})
export class StudentReportModule {}
