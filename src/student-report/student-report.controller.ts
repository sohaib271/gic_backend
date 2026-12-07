import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from 'src/others-stuff/guards/jwt-auth.guard';
import { RolesGuard } from 'src/others-stuff/guards/roles.guard';
import { Roles } from 'src/others-stuff/guards/roles.decorator';
import { StudentReportService } from './student-report.service';
import { CreateStudentReportDto } from './dto/create-student-report.dto';

@UseGuards(AuthGuard)
@Controller('student-report')
export class StudentReportController {
  constructor(private readonly studentReportService: StudentReportService) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles('admin', 'hod', 'proff')
  createReport(@Body() dto: CreateStudentReportDto, @Req() req: any) {
    return this.studentReportService.createReport(dto, req.user.sub);
  }

  /**
   * Student-facing fetch: `GET /student-report/get-student-report?studentId=...`
   * Students may only read their own reports — their id is forced from the
   * token regardless of the query param.
   */
  @Get('get-student-report')
  @UseGuards(RolesGuard)
  @Roles('admin', 'hod', 'proff', 'student')
  getStudentReport(
    @Query('studentId') studentId: string,
    @Query('date') date: string | undefined,
    @Query('subject') subject: string | undefined,
    @Req() req: any,
  ) {
    const effectiveId =
      req.user.role === 'student' ? req.user.sub : studentId;
    return this.studentReportService.getReportsByStudent(
      effectiveId,
      date,
      subject,
    );
  }

  @Get('student/:studentId')
  @UseGuards(RolesGuard)
  @Roles('admin', 'hod', 'proff')
  getByStudent(@Param('studentId') studentId: string) {
    return this.studentReportService.getReportsByStudent(studentId);
  }

  @Get('class/:classId')
  @UseGuards(RolesGuard)
  @Roles('admin', 'hod', 'proff')
  getByClass(@Param('classId') classId: string) {
    return this.studentReportService.getReportsByClass(classId);
  }

  @Get('teacher/:teacherId')
  @UseGuards(RolesGuard)
  @Roles('admin', 'hod', 'proff')
  getByTeacher(@Param('teacherId') teacherId: string) {
    return this.studentReportService.getReportsByTeacher(teacherId);
  }
}
