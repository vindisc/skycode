package com.aicodeassistant.devtask;

/** 开发任务域业务异常：code 稳定可判别，httpStatus 供 Controller 映射。 */
public class DevTaskException extends RuntimeException {

    private final String code;
    private final int httpStatus;

    public DevTaskException(String code, int httpStatus, String message) {
        super(message);
        this.code = code;
        this.httpStatus = httpStatus;
    }

    public static DevTaskException conflict(String code, String message) {
        return new DevTaskException(code, 409, message);
    }

    public static DevTaskException notFound(String code, String message) {
        return new DevTaskException(code, 404, message);
    }

    public static DevTaskException badRequest(String code, String message) {
        return new DevTaskException(code, 400, message);
    }

    public String code() { return code; }

    public int httpStatus() { return httpStatus; }
}
