import { HttpInterceptorFn } from '@angular/common/http';
import { environment } from '../../../environments/environment';

export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const token = localStorage.getItem('token');
  const apiUrl = environment.apiUrl.replace(/\/+$/, '');

  const isApiRequest =
    apiUrl && (request.url === apiUrl || request.url.startsWith(apiUrl + '/'));

  if (token && isApiRequest) {
    return next(
      request.clone({
        setHeaders: {
          Authorization: 'Bearer ' + token,
        },
      }),
    );
  }

  return next(request);
};
