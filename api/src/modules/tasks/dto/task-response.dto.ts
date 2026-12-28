import { TASK_PRIORITIES, TASK_STATUSES } from '@coretask/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Swagger models mirroring `Task*` in `@coretask/types`. */

export class TaskUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Demo Owner' })
  name!: string;

  @ApiProperty({ example: 'demo@coretask.dev' })
  email!: string;

  @ApiProperty({ nullable: true, example: null })
  avatarUrl!: string | null;

  @ApiProperty({ required: false, description: 'True for the hidden account behind an API key.' })
  isServiceAccount?: boolean;
}

export class TagRefDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Urgent' })
  name!: string;

  @ApiProperty({ example: 'red', description: 'A colour token.' })
  color!: string;
}

/** A status or priority by the name and colour it goes by in the project. */
export class TaskStateRefDto {
  @ApiProperty({
    description: 'The definition’s uuid, or the built-in value on a task that has none.',
    example: 'IN_PROGRESS',
  })
  id!: string;

  @ApiProperty({ example: 'In Progress' })
  name!: string;

  @ApiProperty({ example: 'blue', description: 'A colour token.' })
  colorToken!: string;
}

/** Whose subtask a listed task is. */
export class TaskParentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: '17007 Maravillas Cove Drive' })
  title!: string;
}

export class TaskDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  workspaceId!: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  projectId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  sectionId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, description: 'Set when this is a subtask.' })
  parentTaskId!: string | null;

  @ApiPropertyOptional({
    type: () => TaskParentDto,
    nullable: true,
    description:
      'The task or ticket this is a subtask of. Carried by the task list, where `includeSubtasks=true` mixes subtasks in with top-level tasks.',
  })
  parent?: TaskParentDto | null;

  @ApiPropertyOptional({
    type: () => [TaskUserDto],
    description:
      'Who follows the task, first to join first. Carried by the task list and a task’s subtasks.',
  })
  collaborators?: TaskUserDto[];

  @ApiProperty({ example: 'Wire the dashboard summary endpoints' })
  title!: string;

  @ApiProperty({ nullable: true, example: null })
  description!: string | null;

  @ApiProperty({ enum: TASK_STATUSES, example: 'IN_PROGRESS' })
  status!: string;

  @ApiProperty({ enum: TASK_PRIORITIES, example: 'HIGH' })
  priority!: string;

  @ApiPropertyOptional({
    type: () => TaskStateRefDto,
    description:
      'The status by the project’s own name and colour. Carried by a project’s subtask rows.',
  })
  statusRef?: TaskStateRefDto;

  @ApiPropertyOptional({
    type: () => TaskStateRefDto,
    description:
      'The priority by the workspace’s own name and colour. Carried by a project’s subtask rows.',
  })
  priorityRef?: TaskStateRefDto;

  @ApiProperty({ example: 2000, description: 'Fractional ordering within the section.' })
  position!: number;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'The calendar date, at UTC midnight.',
  })
  startDate!: string | null;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'The exact start instant; null means all day.',
  })
  startAt!: string | null;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'The calendar date, at UTC midnight.',
  })
  dueDate!: string | null;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'The exact due instant; null means all day.',
  })
  dueAt!: string | null;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'Derived from `status`; never set directly.',
  })
  completedAt!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, description: 'Non-null means archived.' })
  archivedAt!: string | null;

  @ApiProperty({ nullable: true, example: 120 })
  estimatedMinutes!: number | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  assigneeId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  teamId!: string | null;

  @ApiProperty({
    nullable: true,
    description: 'The team responsible for the task: id, name and colour.',
  })
  team!: { id: string; name: string; color: string } | null;

  @ApiProperty({ type: TaskUserDto, nullable: true })
  assignee!: TaskUserDto | null;

  @ApiProperty({ format: 'uuid' })
  createdById!: string;

  @ApiProperty({ example: 3 })
  subtaskCount!: number;

  @ApiProperty({ example: 1 })
  completedSubtaskCount!: number;

  @ApiProperty({ example: 2, description: 'Live comments; soft-deleted ones are not counted.' })
  commentCount!: number;

  @ApiProperty({ example: 1, description: 'Confirmed uploads only.' })
  attachmentCount!: number;

  @ApiProperty({ type: () => [TagRefDto], description: 'Its tags, alphabetical.' })
  tags!: TagRefDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class TaskProjectRefDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Platform Foundation' })
  name!: string;

  @ApiProperty({ example: 'PLAT' })
  key!: string;

  @ApiProperty({ example: '#6366F1' })
  color!: string;
}

export class TaskSectionRefDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'In Progress' })
  name!: string;
}

export class TaskDetailDto extends TaskDto {
  @ApiProperty({
    type: [TaskDto],
    description:
      'Its direct subtasks. Subtasks nest to any depth: each says how many of its own it has.',
  })
  subtasks!: TaskDto[];

  @ApiProperty({ type: TaskProjectRefDto, nullable: true })
  project!: TaskProjectRefDto | null;

  @ApiProperty({ type: TaskSectionRefDto, nullable: true })
  section!: TaskSectionRefDto | null;

  @ApiProperty({ type: TaskUserDto, nullable: true })
  createdBy!: TaskUserDto | null;

  @ApiProperty({
    nullable: true,
    description: 'Set by "Mark as duplicate": the task this one repeats, as `{ id, title }`.',
    example: null,
  })
  duplicateOf!: { id: string; title: string } | null;

  @ApiPropertyOptional({
    description:
      'The tasks this is a subtask of, top-level task first, as `{ id, title }`. Empty for a top-level task.',
    example: [],
  })
  ancestors?: { id: string; title: string }[];
}

export class TaskListSummaryDto {
  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 17 })
  completed!: number;

  @ApiProperty({ example: 3, description: 'Past due and neither done nor cancelled.' })
  overdue!: number;

  @ApiProperty({ example: 5 })
  unassigned!: number;
}
