package com.xcweb.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configuration.WebSecurityCustomizer;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.firewall.HttpFirewall;
import org.springframework.security.web.firewall.StrictHttpFirewall;
import org.springframework.security.web.header.HeaderWriterFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

@Configuration
@EnableWebSecurity
public class SecurityConfig {

    /**
     * 用于协调 SSE 异步线程与安全响应头过滤器退出时机，杜绝 MockMvc/Servlet 容器并发写响应头竞争。
     */
    public static final String ASYNC_RESPONSE_READY_LATCH = "xcweb.async.response.ready.latch";

    private final JwtAuthenticationFilter jwtAuthenticationFilter;
    private final ObjectMapper objectMapper;

    public SecurityConfig(JwtAuthenticationFilter jwtAuthenticationFilter, ObjectMapper objectMapper) {
        this.jwtAuthenticationFilter = jwtAuthenticationFilter;
        this.objectMapper = objectMapper;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                .csrf(AbstractHttpConfigurer::disable)
                .sessionManagement(sm -> sm.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .dispatcherTypeMatchers(DispatcherType.ASYNC, DispatcherType.ERROR).permitAll()
                        .requestMatchers(HttpMethod.OPTIONS, "/**").permitAll()
                        .requestMatchers("/api/auth/guest", "/api/auth/register", "/api/auth/login",
                                "/api/auth/demo-switch", "/api/auth/mode", "/api/auth/send-code",
                                "/api/auth/reset-password", "/api/auth/refresh-token").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/models").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/models/proxy-usage").authenticated()
                        .requestMatchers(HttpMethod.GET, "/api/models/env-keys").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.POST, "/api/models/import-env").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.POST, "/api/models/restore-presets").hasRole("ADMIN")
                        .requestMatchers(HttpMethod.GET, "/api/models/manage").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.POST, "/api/models", "/api/models/test").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.PUT, "/api/models", "/api/models/**").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.DELETE, "/api/models", "/api/models/**").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers("/api/models/**").hasRole("ADMIN")
                        .requestMatchers(HttpMethod.GET, "/api/suggestions", "/api/suggestions/**").permitAll()
                        .requestMatchers("/api/suggestions", "/api/suggestions/**").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.GET, "/api/tools", "/api/tools/**").permitAll()
                        .requestMatchers("/api/tools", "/api/tools/**").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers(HttpMethod.GET, "/api/skills", "/api/skills/**").permitAll()
                        .requestMatchers("/api/admin/**").hasRole("ADMIN")
                        .requestMatchers("/api/dev/**").hasRole("DEV")
                        .requestMatchers("/api/sync/**").hasAnyRole("USER", "ADMIN", "DEV")
                        .requestMatchers("/api/**").authenticated()
                        .anyRequest().permitAll()
                )
                .exceptionHandling(ex -> ex
                        .authenticationEntryPoint((request, response, authException) -> {
                            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                            response.getWriter().write(objectMapper.writeValueAsString(Map.of(
                                    "code", "UNAUTHORIZED",
                                    "message", "请先登录或获取游客匿名令牌后再访问该接口"
                            )));
                        })
                        .accessDeniedHandler((request, response, accessDeniedException) -> {
                            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                            response.getWriter().write(objectMapper.writeValueAsString(Map.of(
                                    "code", "FORBIDDEN",
                                    "message", "当前角色无权访问该资源"
                            )));
                        })
                )
                .addFilterBefore(new OncePerRequestFilter() {
                    @Override
                    protected void doFilterInternal(HttpServletRequest request,
                                                    HttpServletResponse response,
                                                    FilterChain filterChain) throws ServletException, IOException {
                        CountDownLatch readyLatch = new CountDownLatch(1);
                        request.setAttribute(ASYNC_RESPONSE_READY_LATCH, readyLatch);
                        try {
                            filterChain.doFilter(request, response);
                        } finally {
                            readyLatch.countDown();
                        }
                    }
                }, HeaderWriterFilter.class)
                .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    public HttpFirewall httpFirewall() {
        StrictHttpFirewall firewall = new StrictHttpFirewall();
        firewall.setAllowUrlEncodedSlash(true);
        firewall.setAllowUrlEncodedPercent(true);
        firewall.setAllowBackSlash(true);
        firewall.setAllowUrlEncodedPeriod(true);
        return firewall;
    }

    @Bean
    public WebSecurityCustomizer webSecurityCustomizer() {
        return web -> web.httpFirewall(httpFirewall());
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOriginPatterns(List.of("*"));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"));
        config.setAllowedHeaders(List.of("*"));
        config.setExposedHeaders(List.of("Authorization", "Content-Type"));
        config.setAllowCredentials(true);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }
}
