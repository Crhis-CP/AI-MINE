export class V3ReadError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = "当前内容不可查看") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
